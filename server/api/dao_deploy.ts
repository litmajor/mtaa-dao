import { resolveUserRef } from '../utils/resolveUserRef';
import type { Request, Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { db } from '../db';
import {
  daos,
  daoMemberships,
  vaults, 
  loanFacilities,
  wallets,
  multisigWallets,
  multisigSigners,
} from '../../shared/schema';
import { eq } from 'drizzle-orm';
import { Logger } from '../utils/logger';
import { DAO_TYPE_CONFIG } from '../config/daoTypes';
import {
  evaluateMemberCreationRules,
  formatRuleRejectionMessage,
  logRuleEvaluation,
} from '../services/rules-integration';
import {
  getChamaTreasuryDeployer,
  DAO_TYPE_ENUM,
  type DaoTypeKey,
} from '../../contracts/chamaTreasuryDeployer';
import { ethers } from 'ethers';
import { createWalletIfValid } from '../utils/cryptoWallet';
import { registerEscrowReferral } from '../services/referral-integration';

const logger = new Logger('dao-deploy');

// ── Types ─────────────────────────────────────────────────────────────────────

/**
 * Canonical DAO type IDs — must match DAO_TYPE_CONFIG keys and Solidity enum.
 * Old keys (collective, governance, short_term, free, meta, investment_club)
 * are normalized to these before any processing.
 */
type CanonicalDaoType =
  | 'harambee'
  | 'shortTerm'
  | 'savings'
  | 'merryGoRound'
  | 'community'
  | 'investment';

export interface DaoDeployRequest {
  daoData: {
    name: string;
    description?: string;
    /** Accept canonical or legacy type IDs — normalized internally */
    daoType: string;
    category?: string;
    causeTags?: string[];
    primaryCause?: string;
    treasuryType?: 'cusd' | 'dual' | 'custom';
    customTokenAddress?: string;
    durationDays?: number;
    rotationFrequency?: string;
    rotationContributionAmountKes?: number;
  };
  /** Optional. The founder is the signed-in user, not this value. */
  founderWallet?: string;
  invitedMembers: string[];
  /** Elders/trustees: user ID, wallet address, email, phone or username */
  selectedElders: string[];
  multisig?: {
    enabled?: boolean;
    signers?: string[];
    requiredSignatures?: number;
    /** If set, skip on-chain deployment and use this address directly */
    contractAddress?: string;
  };
}

// ── DAO type normalization ────────────────────────────────────────────────────

/**
 * Map any legacy or variant type string to the canonical type ID.
 * Canonical IDs match DAO_TYPE_CONFIG keys and Solidity DAOType enum.
 */
const LEGACY_TYPE_MAP: Record<string, CanonicalDaoType> = {
  // Old keys
  short_term:       'shortTerm',
  shortterm:        'shortTerm',
  collective:       'savings',
  harambee_fund:    'harambee',
  free:             'savings',
  meta:             'community',
  governance:       'community',
  investment_club:  'investment',
  // Already canonical — included for safety
  harambee:         'harambee',
  shortTerm:        'shortTerm',
  savings:          'savings',
  merryGoRound:     'merryGoRound',
  community:        'community',
  investment:       'investment',
};

function normalizeType(raw: string): CanonicalDaoType {
  const key = raw.replace(/-/g, '_').replace(/\s/g, '_').toLowerCase();
  // Try exact match first
  if (LEGACY_TYPE_MAP[raw]) return LEGACY_TYPE_MAP[raw];
  // Try lowercase normalized
  const found = Object.entries(LEGACY_TYPE_MAP).find(
    ([k]) => k.toLowerCase() === key
  );
  if (found) return found[1];
  logger.warn(`Unknown daoType "${raw}" — defaulting to "savings"`);
  return 'savings';
}

// ── Treasury config (aligned to canonical types) ─────────────────────────────

interface TreasuryConfig {
  requiredSignatures: number;
  dailyLimit: string;
  monthlyBudget: string;
  withdrawalMode: 'direct' | 'multisig';
  supportedTokens: string[];
}

const TREASURY_CONFIG: Record<CanonicalDaoType, Record<string, TreasuryConfig>> = {
  harambee: {
    cusd: {
      requiredSignatures: 2,
      dailyLimit: '5000.00',
      monthlyBudget: '20000.00',
      withdrawalMode: 'direct',
      supportedTokens: ['cUSD'],
    },
  },
  shortTerm: {
    cusd: {
      requiredSignatures: 2,
      dailyLimit: '5000.00',
      monthlyBudget: '50000.00',
      withdrawalMode: 'direct',
      supportedTokens: ['cUSD'],
    },
  },
  savings: {
    cusd: {
      requiredSignatures: 2,
      dailyLimit: '10000.00',
      monthlyBudget: '100000.00',
      withdrawalMode: 'multisig',
      supportedTokens: ['cUSD'],
    },
    dual: {
      requiredSignatures: 2,
      dailyLimit: '15000.00',
      monthlyBudget: '150000.00',
      withdrawalMode: 'multisig',
      supportedTokens: ['cUSD', 'CELO'],
    },
  },
  merryGoRound: {
    cusd: {
      requiredSignatures: 2,
      dailyLimit: '10000.00',
      monthlyBudget: '100000.00',
      withdrawalMode: 'multisig',
      supportedTokens: ['cUSD'],
    },
  },
  community: {
    cusd: {
      requiredSignatures: 3,
      dailyLimit: '25000.00',
      monthlyBudget: '250000.00',
      withdrawalMode: 'multisig',
      supportedTokens: ['cUSD'],
    },
    dual: {
      requiredSignatures: 3,
      dailyLimit: '35000.00',
      monthlyBudget: '350000.00',
      withdrawalMode: 'multisig',
      supportedTokens: ['cUSD', 'CELO'],
    },
    custom: {
      requiredSignatures: 4,
      dailyLimit: '50000.00',
      monthlyBudget: '500000.00',
      withdrawalMode: 'multisig',
      supportedTokens: ['cUSD', 'CELO', 'USDT', 'DAI'],
    },
  },
  investment: {
    cusd: {
      requiredSignatures: 3,
      dailyLimit: '20000.00',
      monthlyBudget: '200000.00',
      withdrawalMode: 'multisig',
      supportedTokens: ['cUSD'],
    },
    dual: {
      requiredSignatures: 3,
      dailyLimit: '30000.00',
      monthlyBudget: '300000.00',
      withdrawalMode: 'multisig',
      supportedTokens: ['cUSD', 'CELO'],
    },
    custom: {
      requiredSignatures: 4,
      dailyLimit: '50000.00',
      monthlyBudget: '500000.00',
      withdrawalMode: 'multisig',
      supportedTokens: ['cUSD', 'CELO', 'USDT', 'DAI'],
    },
  },
};

// ── Validation helpers ────────────────────────────────────────────────────────

const isAddress = (v: string) => /^0x[a-fA-F0-9]{40}$/.test(v);

function formatErrorMeta(err: unknown): Record<string, unknown> {
  if (err instanceof Error) {
    return {
      error: {
        name: err.name,
        message: err.message,
        stack: err.stack,
      },
    };
  }
  return { error: String(err) };
}

// ── Main handler ──────────────────────────────────────────────────────────────

export async function daoDeployHandler(req: Request, res: Response) {
  const { daoData, invitedMembers, selectedElders } =
    req.body as DaoDeployRequest;

  try {
    // The founder is whoever is signed in. Never take identity from the body.
    const founderId: string | undefined = (req as any).user?.id;
    if (!founderId) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    // ── 1. Validate inputs ──────────────────────────────────────────────────

    if (!daoData?.name || !daoData?.daoType) {
      return res.status(400).json({ error: 'daoData.name and daoData.daoType are required' });
    }

    const founder = await resolveUserRef(founderId);
    if (!founder || founder.id !== founderId) {
      return res.status(401).json({ error: 'Signed-in account not found' });
    }

    logger.info(`Creating DAO: "${daoData.name}" for founder: ${founderId}`);

    // Normalize DAO type early — used in all subsequent logic
    const daoType = normalizeType(daoData.daoType);

    // NOTE: DAO type tier gating removed per pricing.md § 3, § 7.
    // No DAO type requires subscription tier to be created.
    // Feature gating (if any) belongs in subscription upsell flow, not creation path.

    const clientContractAddress = (req.body as any)?.multisig?.contractAddress;
    if (clientContractAddress && !isAddress(clientContractAddress)) {
      return res.status(400).json({
        error: `Invalid multisig contractAddress: ${clientContractAddress}`,
      });
    }

    // Elder validation
    if (!selectedElders || selectedElders.length < 1) {
      return res.status(400).json({
        error: 'At least 1 elder required (founder is added automatically)',
      });
    }

    // ── Resolve everyone to existing accounts BEFORE creating anything
    const unresolved: string[] = [];
    const seen = new Set<string>([founderId]);
    const resolveAll = async (refs: string[]) => {
      const people: Array<{ ref: string; user: NonNullable<Awaited<ReturnType<typeof resolveUserRef>>> }> = [];
      for (const ref of refs) {
        const user = await resolveUserRef(ref);
        if (!user) {
          unresolved.push(ref);
        } else if (!seen.has(user.id)) {
          seen.add(user.id);
          people.push({ ref, user });
        }
      }
      return people;
    };
    const elders = await resolveAll(selectedElders);
    const members = await resolveAll(invitedMembers || []);

    if (unresolved.length > 0) {
      return res.status(400).json({
        error: `No account found for: ${unresolved.join(', ')}. Each person needs to sign up before they can be added.`,
        unresolved,
      });
    }
    if (elders.length < 1) {
      return res.status(400).json({ error: 'Choose at least 1 elder other than yourself' });
    }

    // Signer list: founder always first, max 5
    const signerUsers = [founder, ...elders.map((e) => e.user)].slice(0, 5);
    const signers = signerUsers.map((u) => u.id);
    const signerRefs = [founderId, ...elders.map((e) => e.ref)].slice(0, 5);

    // ── 2. Resolve treasury config ──────────────────────────────────────────

    const treasuryType = daoData.treasuryType || 'cusd';
    const treasuryConfig =
      TREASURY_CONFIG[daoType]?.[treasuryType] ??
      TREASURY_CONFIG[daoType]?.cusd ??
      TREASURY_CONFIG.savings.cusd; // safe fallback

    const requiredSignatures = Math.max(
      2,
      Math.min(treasuryConfig.requiredSignatures, signers.length)
    );

    // ── 3. Duration / rotation ──────────────────────────────────────────────

    let durationModel: 'time' | 'rotation' | 'ongoing' = 'ongoing';
    let nextRotationDate: Date | null = null;
    let rotationFrequency: 'weekly' | 'monthly' | 'quarterly' | undefined;

    if (daoType === 'harambee' || daoType === 'shortTerm') {
      durationModel = 'time';
    } else if (daoType === 'merryGoRound') {
      durationModel = 'rotation';
      const requestedFrequency = daoData.rotationFrequency || 'monthly';
      if (!['weekly', 'monthly', 'quarterly'].includes(requestedFrequency)) {
        return res.status(400).json({ error: 'rotationFrequency must be weekly, monthly, or quarterly' });
      }
      rotationFrequency = requestedFrequency as 'weekly' | 'monthly' | 'quarterly';
      const contributionAmount = daoData.rotationContributionAmountKes;
      if (!Number.isSafeInteger(contributionAmount) || Number(contributionAmount) <= 0) {
        return res.status(400).json({ error: 'rotationContributionAmountKes must be a positive whole KES amount' });
      }
      nextRotationDate = calculateNextRotation(
        new Date(),
        rotationFrequency
      );
    }

    // ── 4. Create DAO record ────────────────────────────────────────────────
    // If a DAO with the same name already exists (not counting archived), fail fast
    try {
      const existing = await db.select().from(daos).where(eq(daos.name, daoData.name));
      if (existing.length > 0) {
        return res.status(409).json({ error: 'DAO name already exists' });
      }
    } catch (err) {
      logger.warn('Failed to check existing DAO name', formatErrorMeta(err));
      // continue — we'll let the insert fail if there's a DB constraint later
    }

    const daoId = uuidv4();

    // Work out memberships up front so they can be written with the DAO row.
    const now = new Date();
    const membershipRows: Array<Record<string, unknown>> = [{
      userId: founderId,
      daoId,
      role: 'admin',
      status: 'approved',
      isAdmin: true,
      isElder: true,
      canInitiateWithdrawal: true,
      canApproveWithdrawal: true,
      joinedAt: now,
      createdAt: now,
      updatedAt: now,
    }];
    for (const [role, people] of [['elder', elders], ['member', members]] as const) {
      for (const { ref, user } of people) {
        const ruleResult = await evaluateMemberCreationRules(daoId, {
          memberAddress: ref,
          role,
          joinedAt: now,
        });
        if (!ruleResult.approved) {
          logger.warn(`${role} rejected by rules: ${user.id} — ${formatRuleRejectionMessage(ruleResult.results)}`);
          logRuleEvaluation(daoId, 'member_create', user.id, ruleResult.results);
          continue;
        }
        membershipRows.push({
          userId: user.id,
          daoId,
          role,
          status: 'pending',
          isAdmin: false,
          isElder: role === 'elder',
          canInitiateWithdrawal: false,
          canApproveWithdrawal: role === 'elder',
          joinedAt: now,
          createdAt: now,
          updatedAt: now,
        });
        if (role === 'elder') logRuleEvaluation(daoId, 'member_create', user.id, ruleResult.results);
      }
    }

    let dao: any;
    try {
      // A DAO must never exist without its administrator.
      dao = await db.transaction(async (tx) => {
      const resDao = await tx
        .insert(daos)
        .values({
          id: daoId,
          name: daoData.name,
          description: daoData.description || '',
          creatorId: founderId,
          founderId: founderId,
          daoType,
          access: 'public',
          memberCount: signers.length,

          primaryCause: daoData.primaryCause || '',
          causeTags: daoData.causeTags || [],

          treasuryBalance: '0',
          treasuryMultisigEnabled: true,
          treasuryRequiredSignatures: requiredSignatures,
          treasurySigners: signers,
          treasuryWithdrawalThreshold: String(treasuryConfig.dailyLimit),
          treasuryDailyLimit: treasuryConfig.dailyLimit,
          treasuryMonthlyBudget: treasuryConfig.monthlyBudget,

          vaultAddress: typeof (daoData as any).vaultAddress === 'string' && isAddress((daoData as any).vaultAddress)
            ? (daoData as any).vaultAddress
            : null,
          chamaTreasuryAddress: null,
          withdrawalMode: treasuryConfig.withdrawalMode,
          durationModel,
          rotationFrequency,
          rotationContributionAmountKes: daoType === 'merryGoRound'
            ? daoData.rotationContributionAmountKes
            : null,
          nextRotationDate,
          minElders: 2,
          maxElders: 5,

          // Governance defaults — deferred to Settings post-creation
          quorumPercentage: 50,
          votingPeriod: 48,
          executionDelay: 24,

          plan: daoType,
          metadata: {
            features: DAO_TYPE_CONFIG[daoType]?.features || {},
            durationDays: daoData.durationDays || null,
            createdFromTemplate: daoType,
            treasuryType,
            customTokenAddress: daoData.customTokenAddress || null,
          },
          status: 'active',
          createdAt: new Date(),
          updatedAt: new Date(),
        } as any)
        .returning();

      await tx.insert(daoMemberships).values(membershipRows as any);
      return resDao[0];
      });
      logger.info(`DAO DB record created with ${membershipRows.length} memberships: ${dao.id}`);
    } catch (err: any) {
      // Postgres unique violation
      const msg = String(err?.message || err || '');
      if (err?.code === '23505' || msg.includes('daos_name_unique_idx') || /unique/i.test(msg)) {
        logger.warn('DAO insertion failed due to unique constraint', formatErrorMeta(err));
        return res.status(409).json({ error: 'DAO name already exists' });
      }

      logger.error('Failed creating DAO record', formatErrorMeta(err));
      return res.status(500).json({ error: 'Failed to create DAO' });
    }

    let treasuryAddress: string | null = null;

    // Wire referral service: if a referrer was supplied, register it
    const referrerId = (req.body as any).referrerId || (daoData as any).referrerId;
    if (referrerId) {
      try {
        // Use daoId as escrowId surrogate for referral registration
        await registerEscrowReferral(referrerId, founderId, dao.id);
        logger.info(`Referral registered: ${referrerId} -> ${founderId}`);
      } catch (err) {
        logger.warn('Referral registration failed', formatErrorMeta(err));
      }
    }

    // If client provided a pre-deployed contract address, use it directly
    if (clientContractAddress) {
      treasuryAddress = clientContractAddress;
      logger.info(`Using client-provided treasury address: ${treasuryAddress}`);
    } else {
      // Primary path: deploy via ChamaTreasuryFactory
      const factoryConfigured = !!process.env.CHAMA_FACTORY_CONTRACT_ADDRESS;
      const signerWallets = signerUsers
        .map((u) => u.walletAddress)
        .filter((w): w is string => !!w && isAddress(w));

      if (factoryConfigured && signerWallets.length < signerUsers.length) {
        logger.warn(
          `Skipping on-chain ChamaTreasury deployment: ${signerUsers.length - signerWallets.length} ` +
          `signer(s) have no linked wallet yet. DAO ${dao.id} will use the off-chain ledger.`
        );
      } else if (factoryConfigured) {
        try {
          const signerNames = signers.map((s, i) =>
            i === 0 ? 'Founder' : `Elder ${i}`
          );

          const deployer = getChamaTreasuryDeployer();
          const result = await deployer.deployTreasury({
            chamaName: daoData.name,
            daoId: dao.id,
            signers: signerWallets,
            signerNames,
            requiredSignatures,
            daoType: daoType as DaoTypeKey,
          });

          treasuryAddress = result.treasuryAddress;

          logger.info(
            `ChamaTreasury deployed: ${treasuryAddress} ` +
            `tx: ${result.txHash} fee: ${result.deploymentFee}`
          );
        } catch (err) {
          // Don't fail the whole DAO creation if on-chain deploy fails.
          // Treasury can be deployed later. Log and continue.
          logger.error('ChamaTreasury on-chain deployment failed', err);
          treasuryAddress = null;
        }
      } else {
        // Factory not configured — log warning, continue without on-chain treasury.
        // Set CHAMA_FACTORY_CONTRACT_ADDRESS to enable on-chain deployment.
        logger.warn(
          'CHAMA_FACTORY_CONTRACT_ADDRESS not set — ' +
          'skipping on-chain ChamaTreasury deployment. ' +
          'DAO will use off-chain ledger only until factory is configured.'
        );
      }
    }

    // ── 6. Create vault record ──────────────────────────────────────────────

    const vaultId = uuidv4();

    const [vault] = await db
      .insert(vaults)
      .values({
        id: vaultId,
        daoId: dao.id,
        treasuryId: dao.id,
        ownerType: 'dao',
        ownerId: dao.id,
        creatorId: founderId,
        vaultType: 'dao_treasury',
        name: `${dao.name} Treasury`,
        balance: '0',
        currency: treasuryType === 'dual' ? 'CELO' : 'cUSD',
        address: treasuryAddress || null,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as any)
      .returning();

    logger.info(`Vault record created: ${vault.id}`);

    // ── 6.a Grant roles on an existing MultiAssetVault to the ChamaTreasury
    // If the client provided a `multiAssetVaultAddress` (or daoData.vaultAddress),
    // attempt to grant MANAGER_ROLE and REBALANCER_ROLE to the deployed ChamaTreasury.
    // This is idempotent: we first check hasRole before calling grantRole.
    const multiAssetVaultAddress = (req.body as any).multiAssetVaultAddress || (daoData as any).vaultAddress || null;
    if (multiAssetVaultAddress && treasuryAddress) {
      try {
        const rpcUrl = process.env.CELO_RPC_URL || process.env.RPC_URL;
        const pk = process.env.PLATFORM_PRIVATE_KEY;
        if (!rpcUrl || !pk) throw new Error('Missing PLATFORM_PRIVATE_KEY or RPC URL for role grants');

        const provider = new ethers.JsonRpcProvider(rpcUrl);
        const wallet = createWalletIfValid(pk, provider);
        if (!wallet) throw new Error('Invalid PLATFORM_PRIVATE_KEY; cannot perform on-chain role grants');

        const VAULT_ABI = [
          'function hasRole(bytes32 role, address account) view returns (bool)',
          'function grantRole(bytes32 role, address account)'
        ];

        const vaultContract = new ethers.Contract(multiAssetVaultAddress, VAULT_ABI, wallet);

        const MANAGER_ROLE = ethers.keccak256(ethers.toUtf8Bytes('MANAGER_ROLE'));
        const REBALANCER_ROLE = ethers.keccak256(ethers.toUtf8Bytes('REBALANCER_ROLE'));

        // Helper to grant if missing. Returns txHash string when granted, null otherwise.
        async function ensureGrant(role: string, subject: string): Promise<string | null> {
          try {
            const has = await vaultContract.hasRole(role, subject);
            if (has) {
              logger.info(`Vault ${multiAssetVaultAddress} already has role ${role} for ${subject}`);
              return null;
            }
            const tx = await vaultContract.grantRole(role, subject);
            const receipt = await tx.wait();
            logger.info(`Granted role ${role} to ${subject} on vault ${multiAssetVaultAddress} tx=${receipt.transactionHash}`);
            return receipt.transactionHash as string;
          } catch (err) {
            logger.warn(`Could not grant role ${role} to ${subject} on ${multiAssetVaultAddress}`, formatErrorMeta(err));
            return null;
          }
        }

        // Perform grants but do not fail the overall DAO creation if they fail
        const managerTx = await ensureGrant(MANAGER_ROLE, treasuryAddress);
        if (managerTx) {
          try {
            await db.update(vaults).set({ managerRoleGrantTx: managerTx, updatedAt: new Date() } as any).where(eq(vaults.id, vault.id));
          } catch (err) {
            logger.warn('Failed to persist manager role grant tx in DB', formatErrorMeta(err));
          }
        }

        const rebalancerTx = await ensureGrant(REBALANCER_ROLE, treasuryAddress);
        if (rebalancerTx) {
          try {
            await db.update(vaults).set({ rebalancerRoleGrantTx: rebalancerTx, updatedAt: new Date() } as any).where(eq(vaults.id, vault.id));
          } catch (err) {
            logger.warn('Failed to persist rebalancer role grant tx in DB', formatErrorMeta(err));
          }
        }
      } catch (err) {
        logger.warn('Role grant flow skipped or failed', formatErrorMeta(err));
      }
    }

    // Update DAO record with treasury address if we got one
    if (treasuryAddress) {
      await db
        .update(daos)
        .set({ chamaTreasuryAddress: treasuryAddress, updatedAt: new Date() })
        .where(eq(daos.id, dao.id));
    }

    // ── 7. Create wallet + multisig records ─────────────────────────────────

    const resolvedTreasuryAddress =
      treasuryAddress || `pending-${dao.id}`; // placeholder if not yet deployed

    const [daoWallet] = await db
      .insert(wallets)
      .values({
        userId: founderId,
        daoId: dao.id,
        currency: treasuryType === 'dual' ? 'CELO' : 'cUSD',
        address: resolvedTreasuryAddress,
        walletType: 'dao',
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as any)
      .returning();

    const chainId = Number(process.env.MULTISIG_CHAIN_ID || '42220');
    const chainName =
      chainId === 42220 ? 'celo' : chainId === 1 ? 'ethereum' : String(chainId);

    const [multisig] = await db
      .insert(multisigWallets)
      .values({
        walletId: daoWallet.id,
        daoId: dao.id,
        contractAddress: resolvedTreasuryAddress,
        chain: chainName,
        chainId,
        requiredSignatures,
        totalSigners: signers.length,
        walletStandard: 'chama',   // distinguish from Gnosis
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as any)
      .returning();

    // Signer records. signerAddress falls back to the user ID until a wallet is linked.
    for (let i = 0; i < signerUsers.length; i++) {
      const signer = signerUsers[i];
      await db.insert(multisigSigners).values({
        multisigWalletId: multisig.id,
        signerAddress: signer.walletAddress || signer.id,
        userId: signer.id,
        signerIndex: i,
        role: i === 0 ? 'lead_signer' : 'signer',
        isActive: true,
        joinedAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date(),
      } as any);
    }

    logger.info(
      `Multisig record created: ${multisig.id} ` +
      `required=${requiredSignatures} signers=${signers.length}`
    );

    // ── Optional: deploy LoanFacility contract and record it ───────────────
    const wantLoanFacility = Boolean(
      (daoData as any).enableLoanFacility || (daoData as any).loanFacility?.enabled
    );

    if (wantLoanFacility) {
      const initialFundingStr = (daoData as any).loanFacility?.initialFunding || (daoData as any).initialLoanFund || '0';
      const initialFunding = Number(initialFundingStr) || 0;
      const stablecoinAddr = process.env.STABLECOIN_ADDRESS || null;
      const elderCouncilAddr = resolvedTreasuryAddress; // multisig as elder council

      if (!stablecoinAddr) {
        logger.warn('STABLECOIN_ADDRESS not configured; skipping LoanFacility deploy');
      } else {
        try {
          const deployer = getChamaTreasuryDeployer();
          const fundingAtomic = BigInt(Math.round(initialFunding * 1e18));
          const result = await deployer.deployLoanFacility({
            chamaName: daoData.name,
            daoId: dao.id,
            stablecoin: stablecoinAddr,
            elderCouncil: elderCouncilAddr,
            initialFunding: fundingAtomic,
          });

          // Record in DB
          await db.insert(loanFacilities).values({
            id: uuidv4(),
            daoId: dao.id,
            address: result.loanFacilityAddress,
            stablecoin: stablecoinAddr,
            elderCouncil: elderCouncilAddr,
            fundedAmount: String(initialFunding),
            metadata: {},
            createdAt: new Date(),
            updatedAt: new Date(),
          } as any);

          logger.info(`LoanFacility deployed: ${result.loanFacilityAddress}`);
        } catch (err) {
          logger.error('LoanFacility deployment failed', err);
        }
      }
    }

    // ── Optional: fund rewards manager by pulling from multisig treasury ────
    // If frontend provided rewardsManagerAddress and initialFunding in MTAA (decimal), attempt pull
    const rewardsManagerAddress = (daoData as any).rewardsManagerAddress || (req.body as any).rewardsManagerAddress;
    const rewardsInitialFunding = Number((daoData as any).rewards?.initialFunding || (req.body as any).rewardsInitialFunding || 0);
    if (rewardsManagerAddress && rewardsInitialFunding > 0) {
      try {
        const rpcUrl = process.env.CELO_RPC_URL || process.env.RPC_URL;
        const pk = process.env.PLATFORM_PRIVATE_KEY;
        if (!rpcUrl || !pk) throw new Error('Missing PLATFORM_PRIVATE_KEY or RPC URL');

        const provider = new ethers.JsonRpcProvider(rpcUrl);
        const wallet = createWalletIfValid(pk, provider);
        if (!wallet) throw new Error('Invalid PLATFORM_PRIVATE_KEY; cannot perform on-chain reward pull');

        const REWARDS_ABI = [
          'function pullRewardsFrom(address from, uint256 amount) external',
        ];

        const contract = new ethers.Contract(rewardsManagerAddress, REWARDS_ABI, wallet);
        const amountWei = ethers.parseUnits(String(rewardsInitialFunding), 18);

        // Attempt pull; this requires the multisig (treasury) to have approved the wallet to spend MTAA,
        // or the wallet to be owner of rewards manager. If it fails, log and continue.
        const tx = await contract.pullRewardsFrom(resolvedTreasuryAddress, amountWei);
        const receipt = await tx.wait();
        logger.info(`pullRewardsFrom executed tx: ${receipt.transactionHash}`);
      } catch (err) {
        logger.warn(
          'Could not pull rewards automatically; ensure multisig approved or call pullRewardsFrom manually',
          formatErrorMeta(err)
        );
      }
    }

    // ── 9. Respond ──────────────────────────────────────────────────────────

    return res.status(201).json({
      success: true,
      daoId: dao.id,
      daoAddress: dao.id,
      vaultId: vault.id,
      vaultAddress: treasuryAddress || null,
      treasuryAddress: treasuryAddress || null,
      treasuryPending: !treasuryAddress,
      dao: {
        id: dao.id,
        name: dao.name,
        founderId: dao.founderId,
        daoType,
        vaultId: vault.id,
        withdrawalMode: treasuryConfig.withdrawalMode,
        durationModel,
        signers: signerRefs.map((ref, i) => ({
          address: ref,
          role: i === 0 ? 'founder' : 'elder',
        })),
        requiredSignatures,
        memberCount: dao.memberCount,
        capabilities: getDaoCapabilities(daoType),
      },
    });

  } catch (error) {
    logger.error('DAO creation failed', error);
    return res.status(500).json({
      error: 'Failed to create DAO',
      message: error instanceof Error ? error.message : 'Unknown error',
    });
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function calculateNextRotation(
  from: Date,
  frequency: 'weekly' | 'monthly' | 'quarterly'
): Date {
  const next = new Date(from);
  if (frequency === 'weekly') next.setDate(next.getDate() + 7);
  else if (frequency === 'monthly') next.setMonth(next.getMonth() + 1);
  else next.setMonth(next.getMonth() + 3);
  return next;
}

function getDaoCapabilities(daoType: CanonicalDaoType): string[] {
  const common = [
    'Pooled treasury with transparent records',
    'Multi-signature approvals for withdrawals',
    'Member contribution tracking',
    'Group proposals and voting',
  ];

  const extras: Record<CanonicalDaoType, string[]> = {
    harambee:     ['Fast collection and single disbursement', 'Auto-close after goal reached'],
    shortTerm:    ['Milestone tracking', 'Time-bounded with configurable duration'],
    savings:      ['Recurring contribution cycles', 'Weekly reconciliation digest'],
    merryGoRound: ['Rotation schedule', 'Automated payout order tracking'],
    community:    ['Governance proposals', 'Committee support', 'Elections'],
    investment:   ['Portfolio tracking', 'Yield strategies', 'Dividend distribution', 'Performance reports'],
  };

  return [...common, ...(extras[daoType] || [])];
}