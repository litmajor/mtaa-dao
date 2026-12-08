import { resolveUserRef } from '../utils/resolveUserRef';
import { redis } from '../services/redis';
import crypto from 'crypto';
import type { Request, Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { db } from '../db';
import {
  daos,
  daoMemberships,
  daoInvitations,
  daoTreasuryDeployments,
  vaults,
  loanFacilities,
  multisigWallets,
  multisigSigners,
} from '../../shared/schema';
import { eq, sql } from 'drizzle-orm';
import { Logger } from '../utils/logger';
import { DAO_TYPE_CONFIG } from '../config/daoTypes';
import {
  evaluateMemberCreationRules,
  formatRuleRejectionMessage,
  logRuleEvaluation,
} from '../services/rules-integration';
import {
  getChamaTreasuryDeployer,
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
    vaultAddress?: string;
    enableLoanFacility?: boolean;
    initialLoanFund?: string | number;
    loanFacility?: {
      enabled?: boolean;
      initialFunding?: string | number;
    };
    rewardsManagerAddress?: string;
    rewards?: {
      initialFunding?: string | number;
    };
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
  multiAssetVaultAddress?: string;
  rewardsManagerAddress?: string;
  rewardsInitialFunding?: string | number;
  referrerId?: string;
}

export type SetupStepStatus =
  | { status: 'skipped'; reason?: string }
  | { status: 'missing_config'; missing: string[] }
  | { status: 'pending_treasury'; reason: string }
  | { status: 'deployed'; address: string }
  | { status: 'funded'; txHash: string }
  | { status: 'failed'; error: string };

export interface PostDeploySetupReport {
  loanFacility: SetupStepStatus;
  rewards: SetupStepStatus;
}

// ── DAO type normalization ────────────────────────────────────────────────────

const LEGACY_TYPE_MAP: Record<string, CanonicalDaoType> = {
  // Old keys
  short_term: 'shortTerm',
  shortterm: 'shortTerm',
  collective: 'savings',
  harambee_fund: 'harambee',
  free: 'savings',
  meta: 'community',
  governance: 'community',
  investment_club: 'investment',
  // Already canonical
  harambee: 'harambee',
  shortTerm: 'shortTerm',
  savings: 'savings',
  merryGoRound: 'merryGoRound',
  community: 'community',
  investment: 'investment',
};

function normalizeType(raw: string): CanonicalDaoType {
  const key = raw.replace(/-/g, '_').replace(/\s/g, '_').toLowerCase();
  if (LEGACY_TYPE_MAP[raw]) return LEGACY_TYPE_MAP[raw];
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

// ── Validation & helpers ──────────────────────────────────────────────────────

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

function calculateNextRotation(
  fromDate: Date,
  frequency: 'weekly' | 'monthly' | 'quarterly'
): Date {
  const next = new Date(fromDate.getTime());
  if (frequency === 'weekly') {
    next.setUTCDate(next.getUTCDate() + 7);
  } else if (frequency === 'quarterly') {
    next.setUTCMonth(next.getUTCMonth() + 3);
  } else {
    next.setUTCMonth(next.getUTCMonth() + 1);
  }
  return next;
}

function getDaoCapabilities(daoType: CanonicalDaoType) {
  return {
    supportsRotation: daoType === 'merryGoRound',
    supportsTimeBoundedCampaign: daoType === 'harambee' || daoType === 'shortTerm',
    supportsYieldStrategies: daoType === 'savings' || daoType === 'investment',
    supportsMultisigTreasury: true,
  };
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

    const daoType = normalizeType(daoData.daoType);

    const clientContractAddress = (req.body as any)?.multisig?.contractAddress;
    if (clientContractAddress && !isAddress(clientContractAddress)) {
      return res.status(400).json({
        error: `Invalid multisig contractAddress: ${clientContractAddress}`,
      });
    }

    if (!selectedElders || selectedElders.length < 1) {
      return res.status(400).json({
        error: 'At least 1 elder required (founder is added automatically)',
      });
    }

    if (await creationAttemptsExceeded(founderId)) {
      return res.status(429).json({ error: 'Too many DAO creation attempts. Try again later.' });
    }

    const unresolvedElders: string[] = [];
    const unresolvedWallets: string[] = [];
    const pendingInvites: Array<{ email?: string; phone?: string }> = [];
    const seen = new Set<string>([founderId]);

    const resolveAll = async (refs: string[], asMembers: boolean) => {
      const people: Array<{
        ref: string;
        user: NonNullable<Awaited<ReturnType<typeof resolveUserRef>>>;
      }> = [];
      for (const ref of refs) {
        const user = await resolveUserRef(ref);
        if (user) {
          if (!seen.has(user.id)) {
            seen.add(user.id);
            people.push({ ref, user });
          }
        } else if (!asMembers) {
          unresolvedElders.push(ref);
        } else if (ref.includes('@')) {
          pendingInvites.push({ email: ref.trim().toLowerCase() });
        } else if (/^\+?\d[\d\s-]{7,18}$/.test(ref.trim())) {
          pendingInvites.push({ phone: ref.trim() });
        } else {
          unresolvedWallets.push(ref);
        }
      }
      return people;
    };

    const elders = await resolveAll(selectedElders, false);
    const members = await resolveAll(invitedMembers || [], true);

    if (unresolvedElders.length > 0) {
      return res.status(400).json({
        error: `No account found for: ${unresolvedElders.join(', ')}. Each elder needs to sign up first, because elders co-sign payouts.`,
        unresolved: unresolvedElders,
      });
    }
    if (unresolvedWallets.length > 0) {
      return res.status(400).json({
        error: `Cannot add by wallet address unless its owner has linked and verified it: ${unresolvedWallets.join(', ')}. Use a phone number or email instead.`,
        unresolved: unresolvedWallets,
      });
    }
    if (elders.length < 1) {
      return res.status(400).json({ error: 'Choose at least 1 elder other than yourself' });
    }

    const signerUsers = [founder, ...elders.map((e) => e.user)].slice(0, 5);
    const signers = signerUsers.map((u) => u.id);
    const signerRefs = [founderId, ...elders.map((e) => e.ref)].slice(0, 5);

    // ── 2. Resolve treasury config ──────────────────────────────────────────

    const treasuryType = daoData.treasuryType || 'cusd';
    const treasuryConfig =
      TREASURY_CONFIG[daoType]?.[treasuryType] ??
      TREASURY_CONFIG[daoType]?.cusd ??
      TREASURY_CONFIG.savings.cusd;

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
      nextRotationDate = calculateNextRotation(new Date(), rotationFrequency);
    }

    // ── 4. Pre-check duplicate DAO name & prepare memberships ───────────────

    const [nameTaken] = await db
      .select({ id: daos.id })
      .from(daos)
      .where(sql`lower(${daos.name}) = ${daoData.name.toLowerCase()}`)
      .limit(1);
    if (nameTaken) {
      return res.status(409).json({ error: 'DAO name already exists' });
    }

    const daoId = uuidv4();
    const now = new Date();
    const membershipRows: Array<Record<string, unknown>> = [
      {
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
      },
    ];

    for (const [role, people] of [['elder', elders], ['member', members]] as const) {
      for (const { ref, user } of people) {
        const ruleResult = await evaluateMemberCreationRules(daoId, {
          memberAddress: ref,
          role,
          joinedAt: now,
        });
        if (!ruleResult.approved) {
          logger.warn(
            `${role} rejected by rules: ${user.id} — ${formatRuleRejectionMessage(ruleResult.results)}`
          );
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
        if (role === 'elder') {
          logRuleEvaluation(daoId, 'member_create', user.id, ruleResult.results);
        }
      }
    }

    // ── 5. Optional on-chain ChamaTreasury deployment ──────────────────────

    let treasuryAddress: string | null = null;
    const grantTxs: { manager?: string; rebalancer?: string } = {};
    const vaultId = uuidv4();

    if (clientContractAddress) {
      treasuryAddress = clientContractAddress;
      logger.info(`Using client-provided treasury address: ${treasuryAddress}`);
    } else {
      const factoryConfigured = !!process.env.CHAMA_FACTORY_CONTRACT_ADDRESS;
      const signerWallets = signerUsers
        .filter((u) => u.walletVerifiedAt)
        .map((u) => u.walletAddress)
        .filter((w): w is string => !!w && isAddress(w));

      if (factoryConfigured && signerWallets.length < signerUsers.length) {
        logger.warn(
          `Skipping on-chain ChamaTreasury deployment: ${signerUsers.length - signerWallets.length} ` +
            `signer(s) have no verified wallet yet. DAO ${daoId} will use the off-chain ledger.`
        );
      } else if (factoryConfigured) {
        try {
          const signerNames = signers.map((_, i) =>
            i === 0 ? 'Founder' : `Elder ${i}`
          );
          const deployer = getChamaTreasuryDeployer();
          const result = await deployer.deployTreasury({
            chamaName: daoData.name,
            daoId,
            signers: signerWallets,
            signerNames,
            requiredSignatures,
            daoType: daoType as DaoTypeKey,
          });
          treasuryAddress = result.treasuryAddress;
          logger.info(
            `ChamaTreasury deployed: ${treasuryAddress} tx: ${result.txHash} fee: ${result.deploymentFee}`
          );
        } catch (err) {
          logger.error('ChamaTreasury on-chain deployment failed', formatErrorMeta(err));
          treasuryAddress = null;
        }
      } else {
        logger.warn(
          'CHAMA_FACTORY_CONTRACT_ADDRESS not set — skipping on-chain ChamaTreasury deployment.'
        );
      }
    }

    // ── 6.a Optional MultiAssetVault role grants ────────────────────────────

    const multiAssetVaultAddress =
      (req.body as any).multiAssetVaultAddress || (daoData as any).vaultAddress || null;
    if (multiAssetVaultAddress && treasuryAddress) {
      try {
        const rpcUrl = process.env.CELO_RPC_URL || process.env.RPC_URL;
        const pk = process.env.PLATFORM_PRIVATE_KEY;
        if (!rpcUrl || !pk) {
          throw new Error('Missing PLATFORM_PRIVATE_KEY or RPC URL for role grants');
        }

        const provider = new ethers.JsonRpcProvider(rpcUrl);
        const wallet = createWalletIfValid(pk, provider);
        if (!wallet) {
          throw new Error('Invalid PLATFORM_PRIVATE_KEY; cannot perform on-chain role grants');
        }

        const VAULT_ABI = [
          'function hasRole(bytes32 role, address account) view returns (bool)',
          'function grantRole(bytes32 role, address account)',
        ];
        const vaultContract = new ethers.Contract(multiAssetVaultAddress, VAULT_ABI, wallet);
        const MANAGER_ROLE = ethers.keccak256(ethers.toUtf8Bytes('MANAGER_ROLE'));
        const REBALANCER_ROLE = ethers.keccak256(ethers.toUtf8Bytes('REBALANCER_ROLE'));

        async function ensureGrant(role: string, subject: string): Promise<string | null> {
          try {
            const has = await vaultContract.hasRole(role, subject);
            if (has) {
              logger.info(`Vault ${multiAssetVaultAddress} already has role ${role} for ${subject}`);
              return null;
            }
            const tx = await vaultContract.grantRole(role, subject);
            const receipt = await tx.wait();
            logger.info(
              `Granted role ${role} to ${subject} on vault ${multiAssetVaultAddress} tx=${receipt.transactionHash}`
            );
            return receipt.transactionHash as string;
          } catch (err) {
            logger.warn(
              `Could not grant role ${role} to ${subject} on ${multiAssetVaultAddress}`,
              formatErrorMeta(err)
            );
            return null;
          }
        }

        const managerTx = await ensureGrant(MANAGER_ROLE, treasuryAddress);
        if (managerTx) grantTxs.manager = managerTx;

        const rebalancerTx = await ensureGrant(REBALANCER_ROLE, treasuryAddress);
        if (rebalancerTx) grantTxs.rebalancer = rebalancerTx;
      } catch (err) {
        logger.warn('Role grant flow skipped or failed', formatErrorMeta(err));
      }
    }

    // ── 7. Atomic DB persistence ──────────────────────────────────────────

    let dao: any;
    let vault: any;
    let multisig: any;
    try {
      dao = await db.transaction(async (tx) => {
        const resDao = await tx
          .insert(daos)
          .values({
            id: daoId,
            name: daoData.name,
            description: daoData.description || '',
            creatorId: founderId,
            founderId,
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

            vaultAddress:
              typeof (daoData as any).vaultAddress === 'string' &&
              isAddress((daoData as any).vaultAddress)
                ? (daoData as any).vaultAddress
                : null,
            chamaTreasuryAddress: null,
            withdrawalMode: treasuryConfig.withdrawalMode,
            durationModel,
            rotationFrequency,
            rotationContributionAmountKes:
              daoType === 'merryGoRound'
                ? daoData.rotationContributionAmountKes
                : null,
            nextRotationDate,
            minElders: 2,
            maxElders: 5,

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

        if (pendingInvites.length > 0) {
          const expires = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
          await tx.insert(daoInvitations).values(
            pendingInvites.map((inv) => ({
              daoId,
              invitedBy: founderId,
              invitedEmail: inv.email,
              invitedPhone: inv.phone,
              role: 'member',
              inviteLink: crypto.randomBytes(24).toString('hex'),
              status: 'pending',
              expiresAt: expires,
              userExistedAtInvite: false,
            })) as any
          );
        }

        if (treasuryAddress) {
          await tx
            .update(daos)
            .set({ chamaTreasuryAddress: treasuryAddress, updatedAt: new Date() })
            .where(eq(daos.id, daoId));
        }

        const resolvedAddr = treasuryAddress || `pending-${daoId}`;
        const currency = treasuryType === 'dual' ? 'CELO' : 'cUSD';

        [vault] = await tx
          .insert(vaults)
          .values({
            id: vaultId,
            daoId,
            treasuryId: daoId,
            ownerType: 'dao',
            ownerId: daoId,
            creatorId: founderId,
            vaultType: 'dao_treasury',
            name: `${daoData.name} Treasury`,
            balance: '0',
            currency,
            address: treasuryAddress || null,
            isActive: true,
            managerRoleGrantTx: grantTxs.manager,
            rebalancerRoleGrantTx: grantTxs.rebalancer,
            createdAt: new Date(),
            updatedAt: new Date(),
          } as any)
          .returning();

        const chainId = Number(process.env.MULTISIG_CHAIN_ID || '42220');
        const chainName =
          chainId === 42220 ? 'celo' : chainId === 1 ? 'ethereum' : String(chainId);

        [multisig] = await tx
          .insert(multisigWallets)
          .values({
            daoId,
            contractAddress: resolvedAddr,
            chain: chainName,
            chainId,
            requiredSignatures,
            totalSigners: signers.length,
            walletStandard: 'chama',
            isActive: true,
            createdAt: new Date(),
            updatedAt: new Date(),
          } as any)
          .returning();

        await tx.insert(daoTreasuryDeployments).values({
          daoId,
          chainId,
          address: treasuryAddress || null,
          status: treasuryAddress ? 'deployed' : 'not_deployed',
          controlType: treasuryAddress ? 'onchain_multisig' : 'application_approval',
          requiredSignatures,
          totalSigners: signers.length,
          deployedAt: treasuryAddress ? new Date() : null,
          legacyMultisigWalletId: multisig.id,
        } as any);

        await tx.insert(multisigSigners).values(
          signerUsers.map((signer, i) => ({
            multisigWalletId: multisig.id,
            signerAddress: (signer.walletVerifiedAt && signer.walletAddress) || signer.id,
            userId: signer.id,
            signerIndex: i,
            role: i === 0 ? 'lead_signer' : 'signer',
            isActive: true,
            joinedAt: new Date(),
            createdAt: new Date(),
            updatedAt: new Date(),
          })) as any
        );

        return resDao[0];
      });
      logger.info(`DAO DB record created with ${membershipRows.length} memberships: ${dao.id}`);
    } catch (err: any) {
      const msg = String(err?.message || err || '');
      if (err?.code === '23505' || msg.includes('daos_name_unique_idx') || /unique/i.test(msg)) {
        logger.warn('DAO insertion failed due to unique constraint', formatErrorMeta(err));
        return res.status(409).json({ error: 'DAO name already exists' });
      }
      logger.error(
        `Failed creating DAO record${treasuryAddress ? ` (on-chain treasury ${treasuryAddress} was already deployed and needs attaching)` : ''}`,
        formatErrorMeta(err)
      );
      return res.status(500).json({ error: 'Failed to create DAO' });
    }

    // ── 8. Optional post-transaction setup (LoanFacility & Rewards) ─────────

    const referrerId = (req.body as any).referrerId || (daoData as any).referrerId;
    if (referrerId) {
      try {
        await registerEscrowReferral(referrerId, founderId, dao.id);
        logger.info(`Referral registered: ${referrerId} -> ${founderId}`);
      } catch (err) {
        logger.warn('Referral registration failed', formatErrorMeta(err));
      }
    }

    const postDeploySetup: PostDeploySetupReport = {
      loanFacility: { status: 'skipped' },
      rewards: { status: 'skipped' },
    };

    const wantLoanFacility = Boolean(
      (daoData as any).enableLoanFacility || (daoData as any).loanFacility?.enabled
    );

    if (wantLoanFacility) {
      const initialFundingStr =
        (daoData as any).loanFacility?.initialFunding ||
        (daoData as any).initialLoanFund ||
        '0';
      const initialFunding = Number(initialFundingStr) || 0;
      const stablecoinAddr = process.env.STABLECOIN_ADDRESS || null;

      if (!stablecoinAddr) {
        const msg = 'STABLECOIN_ADDRESS not configured; skipping LoanFacility deploy';
        logger.warn(msg, { daoId: dao.id });
        postDeploySetup.loanFacility = {
          status: 'missing_config',
          missing: ['STABLECOIN_ADDRESS'],
        };
      } else if (!treasuryAddress) {
        const msg =
          'No deployed ChamaTreasury address yet; skipping LoanFacility deploy until treasury is deployed';
        logger.warn(msg, { daoId: dao.id });
        postDeploySetup.loanFacility = {
          status: 'pending_treasury',
          reason: msg,
        };
      } else {
        try {
          const deployer = getChamaTreasuryDeployer();
          const fundingAtomic = BigInt(Math.round(initialFunding * 1e18));
          const result = await deployer.deployLoanFacility({
            chamaName: daoData.name,
            daoId: dao.id,
            stablecoin: stablecoinAddr,
            elderCouncil: treasuryAddress,
            initialFunding: fundingAtomic,
          });

          await db.insert(loanFacilities).values({
            id: uuidv4(),
            daoId: dao.id,
            address: result.loanFacilityAddress,
            stablecoin: stablecoinAddr,
            elderCouncil: treasuryAddress,
            fundedAmount: String(initialFunding),
            metadata: {},
            createdAt: new Date(),
            updatedAt: new Date(),
          } as any);

          logger.info(`LoanFacility deployed: ${result.loanFacilityAddress}`);
          postDeploySetup.loanFacility = {
            status: 'deployed',
            address: result.loanFacilityAddress,
          };
        } catch (err) {
          const errorMessage = err instanceof Error ? err.message : String(err);
          logger.error('LoanFacility deployment failed', {
            daoId: dao.id,
            ...formatErrorMeta(err),
          });
          postDeploySetup.loanFacility = {
            status: 'failed',
            error: errorMessage,
          };
        }
      }
    }

    const rewardsManagerAddress =
      (daoData as any).rewardsManagerAddress || (req.body as any).rewardsManagerAddress;
    const rewardsInitialFunding = Number(
      (daoData as any).rewards?.initialFunding ||
        (req.body as any).rewardsInitialFunding ||
        0
    );

    if (rewardsManagerAddress && rewardsInitialFunding > 0) {
      const rpcUrl = process.env.CELO_RPC_URL || process.env.RPC_URL;
      const pk = process.env.PLATFORM_PRIVATE_KEY;
      const missingEnv: string[] = [];
      if (!rpcUrl) missingEnv.push('CELO_RPC_URL (or RPC_URL)');
      if (!pk) missingEnv.push('PLATFORM_PRIVATE_KEY');

      if (!isAddress(rewardsManagerAddress)) {
        postDeploySetup.rewards = {
          status: 'failed',
          error: `Invalid rewardsManagerAddress: ${rewardsManagerAddress}`,
        };
      } else if (missingEnv.length > 0) {
        logger.warn('Missing RPC or PLATFORM_PRIVATE_KEY for rewards setup', {
          daoId: dao.id,
          missingEnv,
        });
        postDeploySetup.rewards = {
          status: 'missing_config',
          missing: missingEnv,
        };
      } else if (!treasuryAddress) {
        const msg =
          'No deployed ChamaTreasury address yet; skipping automatic rewards pull';
        logger.warn(msg, { daoId: dao.id });
        postDeploySetup.rewards = {
          status: 'pending_treasury',
          reason: msg,
        };
      } else {
        try {
          const provider = new ethers.JsonRpcProvider(rpcUrl);
          const wallet = createWalletIfValid(pk!, provider);
          if (!wallet) {
            throw new Error(
              'Invalid PLATFORM_PRIVATE_KEY; cannot perform on-chain reward pull'
            );
          }

          const REWARDS_ABI = [
            'function pullRewardsFrom(address from, uint256 amount) external',
          ];
          const contract = new ethers.Contract(rewardsManagerAddress, REWARDS_ABI, wallet);
          const amountWei = ethers.parseUnits(String(rewardsInitialFunding), 18);

          const tx = await contract.pullRewardsFrom(treasuryAddress, amountWei);
          const receipt = await tx.wait();
          const txHash = String(receipt?.hash || receipt?.transactionHash || tx.hash);

          logger.info(`pullRewardsFrom executed tx: ${txHash}`, { daoId: dao.id });
          postDeploySetup.rewards = {
            status: 'funded',
            txHash,
          };
        } catch (err) {
          const errorMessage = err instanceof Error ? err.message : String(err);
          logger.warn(
            'Could not pull rewards automatically; ensure multisig approved or call pullRewardsFrom manually',
            { daoId: dao.id, ...formatErrorMeta(err) }
          );
          postDeploySetup.rewards = {
            status: 'failed',
            error: errorMessage,
          };
        }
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
      setup: postDeploySetup,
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

const localAttempts = new Map<string, { count: number; resetAt: number }>();

async function creationAttemptsExceeded(founderId: string): Promise<boolean> {
  const limit = 10;
  const windowSeconds = 3600;
  try {
    const count = await redis.incrWithExpiry(`dao-create-lookups:${founderId}`, windowSeconds);
    return count > limit;
  } catch {
    const now = Date.now();
    const existing = localAttempts.get(founderId);
    if (!existing || existing.resetAt <= now) {
      localAttempts.set(founderId, { count: 1, resetAt: now + windowSeconds * 1000 });
      return false;
    }
    existing.count += 1;
    return existing.count > limit;
  }
}