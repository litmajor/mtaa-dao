import { resolveUserRef } from '../utils/resolveUserRef';
import { AssetError, resolveNewTreasuryAsset } from '../services/assetRegistry';
import { redis } from '../services/redis';
import crypto from 'crypto';
import type { Request, Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { db } from '../db';
import {
  daos,
  daoCreationTracker,
  daoMemberships,
  daoInvitations,
  daoTreasuryDeployments,
  users,
  vaults, 
  multisigWallets,
  multisigSigners,
} from '../../shared/schema';
import { and, eq, sql } from 'drizzle-orm';
import { Logger } from '../utils/logger';
import { DAO_TYPE_CONFIG } from '../config/daoTypes';
import {
  resolveChamaTimelockConfig,
  TimelockConfigValidationError,
  type ChamaTimelockInput,
  type ResolvedChamaTimelockConfig,
} from '../config/treasuryTimelockConfig';
import {
  evaluateMemberCreationRules,
  formatRuleRejectionMessage,
  logRuleEvaluation,
} from '../services/rules-integration';
import {
  DAO_TYPE_ENUM,
  type DaoTypeKey,
} from '../../contracts/chamaTreasuryDeployer';
import { ethers } from 'ethers';
import { registerEscrowReferral } from '../services/referral-integration';
import { runDeployment } from '../services/treasuryDeploymentService';
import {
  DaoCreationEligibilityError,
  daoAbusePreventionService,
} from '../services/daoAbusePreventionService';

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
    timelockConfig?: ChamaTimelockInput;
    targetAmountCusd?: number | string;
    targetAmountKes?: number | string;
    smallTransferLimitCusd?: number | string;
    smallTransferLimitKes?: number | string;
    smallTransferPctOfTarget?: number | string;
    smallTransferDelaySeconds?: number | string;
    smallTransferDelayHours?: number | string;
    largeTransferDelaySeconds?: number | string;
    largeTransferDelayHours?: number | string;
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
    timelockConfig?: ChamaTimelockInput;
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
      withdrawalMode: 'direct',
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
    const internalSpawnReference = (req as any).internalDaoSpawnReference as string | undefined;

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

    // A treasury address is never taken from the client. MtaaDAO deploys the contract through
    // the factory and records the address only after reading it back from the chain.
    if ((req.body as any)?.multisig?.contractAddress) {
      return res.status(400).json({
        error: 'Treasury addresses are assigned by MtaaDAO after on-chain verification and cannot be supplied.',
      });
    }

    // Elder validation
    if (!selectedElders || selectedElders.length < 1) {
      return res.status(400).json({
        error: 'At least 1 elder required (founder is added automatically)',
      });
    }

    // ── Resolve people to existing accounts BEFORE creating anything.
    // Elders become signers, so they must already have accounts. Members without an
    // account get an invitation instead, so the response does not reveal whether a
    // phone number or email is registered.
    if (await creationAttemptsExceeded(founderId)) {
      return res.status(429).json({ error: 'Too many DAO creation attempts. Try again later.' });
    }

    const unresolvedElders: string[] = [];
    const unresolvedWallets: string[] = [];
    const pendingInvites: Array<{ email?: string; phone?: string }> = [];
    const seen = new Set<string>([founderId]);
    const resolveAll = async (refs: string[], asMembers: boolean) => {
      const people: Array<{ ref: string; user: NonNullable<Awaited<ReturnType<typeof resolveUserRef>>> }> = [];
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
    if (!internalSpawnReference) {
      try {
        const existing = await db.select().from(daos).where(eq(daos.name, daoData.name));
        if (existing.length > 0) {
          return res.status(409).json({ error: 'DAO name already exists' });
        }
      } catch (err) {
        logger.warn('Failed to check existing DAO name', formatErrorMeta(err));
        // continue — we'll let the insert fail if there's a DB constraint later
      }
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

    // On-chain work first, so that every database row below is written in one transaction.
    // A name clash is checked up front so no gas is spent on a DAO that cannot be saved.
    if (!internalSpawnReference) {
      const [nameTaken] = await db.select({ id: daos.id }).from(daos)
        .where(sql`lower(${daos.name}) = ${daoData.name.toLowerCase()}`)
        .limit(1);
      if (nameTaken) return res.status(409).json({ error: 'DAO name already exists' });
    }

    const vaultId = uuidv4();

    // On-chain deployment is a recorded job that runs after the DAO exists. Here we only decide
    // whether this DAO is eligible and what the deployed contract must look like.
    const factoryConfigured = !!(process.env.CHAMA_FACTORY_CONTRACT_ADDRESS || process.env.FACTORY_CONTRACT_ADDRESS);
    const signerWallets = signerUsers
      .filter((u) => u.walletVerifiedAt)
      .map((u) => u.walletAddress)
      .filter((w): w is string => !!w && isAddress(w));
    const allSignersVerified = signerWallets.length === signerUsers.length;
    // ChamaTreasury v2 needs 3 to 10 signers. Smaller groups stay on application approvals.
    const signerCountOk = signerUsers.length >= 3 && signerUsers.length <= 10;
    const wantOnchain = factoryConfigured && allSignersVerified && signerCountOk;
    if (factoryConfigured && allSignersVerified && !signerCountOk) {
      logger.warn(`On-chain ChamaTreasury needs 3 to 10 signers; DAO ${daoId} has ${signerUsers.length}. It uses application-level approvals.`);
    } else if (factoryConfigured && !allSignersVerified) {
      logger.warn(
        `Skipping on-chain ChamaTreasury deployment: ${signerUsers.length - signerWallets.length} ` +
        `signer(s) have no verified wallet yet. DAO ${daoId} will use application-level approvals.`
      );
    } else if (!factoryConfigured) {
      logger.warn('CHAMA_FACTORY_CONTRACT_ADDRESS not set: DAO uses application-level approvals until a factory is configured.');
    }
    // The contract refuses a threshold equal to the signer count (one lost wallet would freeze it).
    // A group that asked for N-of-N is deployed as (N-1)-of-N, and can add signers later.
    const deployThreshold = wantOnchain ? Math.max(2, Math.min(requiredSignatures, signerUsers.length - 1)) : requiredSignatures;
    if (wantOnchain && deployThreshold < requiredSignatures) {
      logger.warn(`DAO ${daoId}: threshold lowered from ${requiredSignatures} to ${deployThreshold} so it stays below the signer count (${signerUsers.length}).`);
    }
    const expectedSigners = signerWallets.map((address, i) => ({
      address: ethers.getAddress(address),
      name: i === 0 ? 'Founder' : `Elder ${i}`,
    }));
    const wantLoanFacility = Boolean(
      (daoData as any).enableLoanFacility || (daoData as any).loanFacility?.enabled
    );
    const rewardsManagerAddress = (daoData as any).rewardsManagerAddress || (req.body as any).rewardsManagerAddress;
    const rewardsInitialFunding = Number((daoData as any).rewards?.initialFunding || (req.body as any).rewardsInitialFunding || 0);
    const rawVaultAddr = (req.body as any).multiAssetVaultAddress || (daoData as any).vaultAddress || null;

    const rawTimelockInput: ChamaTimelockInput = {
      ...(daoData.timelockConfig || (req.body as any).multisig?.timelockConfig || {}),
      ...(daoData.targetAmountCusd !== undefined && { targetAmountCusd: daoData.targetAmountCusd }),
      ...(daoData.targetAmountKes !== undefined && { targetAmountKes: daoData.targetAmountKes }),
      ...(daoData.smallTransferLimitCusd !== undefined && { smallTransferLimitCusd: daoData.smallTransferLimitCusd }),
      ...(daoData.smallTransferLimitKes !== undefined && { smallTransferLimitKes: daoData.smallTransferLimitKes }),
      ...(daoData.smallTransferPctOfTarget !== undefined && { smallTransferPctOfTarget: daoData.smallTransferPctOfTarget }),
      ...(daoData.smallTransferDelaySeconds !== undefined && { smallTransferDelaySeconds: daoData.smallTransferDelaySeconds }),
      ...(daoData.smallTransferDelayHours !== undefined && { smallTransferDelayHours: daoData.smallTransferDelayHours }),
      ...(daoData.largeTransferDelaySeconds !== undefined && { largeTransferDelaySeconds: daoData.largeTransferDelaySeconds }),
      ...(daoData.largeTransferDelayHours !== undefined && { largeTransferDelayHours: daoData.largeTransferDelayHours }),
    };

    // One settlement asset per treasury, chosen now and checked against the contract after deployment.
    let treasuryAsset: ReturnType<typeof resolveNewTreasuryAsset>;
    try {
      treasuryAsset = resolveNewTreasuryAsset(
        (req.body as any).treasuryAsset ?? (daoData as any).treasuryAsset ?? process.env.TREASURY_DEFAULT_ASSET ?? null
      );
    } catch (err) {
      if (err instanceof AssetError) return res.status(400).json({ error: err.message, code: err.code });
      throw err;
    }

    let resolvedTimelock: ResolvedChamaTimelockConfig;
    try {
      resolvedTimelock = await resolveChamaTimelockConfig(rawTimelockInput, { daoType, decimals: treasuryAsset.decimals });
    } catch (err) {
      if (err instanceof TimelockConfigValidationError) {
        return res.status(400).json({ error: err.message });
      }
      throw err;
    }

    const postDeployConfig = {
      asset: { symbol: treasuryAsset.symbol, address: treasuryAsset.address, decimals: treasuryAsset.decimals },
      multiAssetVaultAddress: typeof rawVaultAddr === 'string' && isAddress(rawVaultAddr) ? rawVaultAddr : null,
      loanFacility: wantLoanFacility
        ? { initialFunding: Number((daoData as any).loanFacility?.initialFunding || (daoData as any).initialLoanFund || 0) || 0 }
        : null,
      rewards: rewardsManagerAddress && isAddress(rewardsManagerAddress) && rewardsInitialFunding > 0
        ? { managerAddress: rewardsManagerAddress, initialFunding: rewardsInitialFunding }
        : null,
      timelockConfig: resolvedTimelock,
    };

    let dao: any;
    let vault: any;
    let multisig: any;
    let existingSpawn = false;
    try {
      // A DAO must never exist without its administrator.
      dao = await db.transaction(async (tx) => {
        await tx.select({ id: users.id })
          .from(users)
          .where(eq(users.id, founderId))
          .for('update')
          .limit(1);

        if (internalSpawnReference) {
          const [existingCreation] = await tx.select({ daoId: daoCreationTracker.daoId })
            .from(daoCreationTracker)
            .where(and(
              eq(daoCreationTracker.userId, founderId),
              eq(daoCreationTracker.spawnReference, internalSpawnReference),
            ))
            .limit(1);
          if (existingCreation) {
            const [existingDao] = await tx.select()
              .from(daos)
              .where(eq(daos.id, existingCreation.daoId))
              .limit(1);
            if (existingDao) {
              existingSpawn = true;
              return existingDao;
            }
          }
        }

        const [existingName] = await tx.select({ id: daos.id })
          .from(daos)
          .where(eq(daos.name, daoData.name))
          .limit(1);
        if (existingName) {
          const error = new Error('DAO name already exists');
          error.name = 'DaoNameConflictError';
          throw error;
        }

        const eligibility = await daoAbusePreventionService.canUserCreateDao(founderId, tx);
        if (!eligibility.canCreate) throw new DaoCreationEligibilityError(eligibility);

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
            executionDelay: Math.max(1, Math.round(resolvedTimelock.largeTransferDelaySeconds / 3600)),

            plan: daoType,
            metadata: {
              features: DAO_TYPE_CONFIG[daoType]?.features || {},
              durationDays: daoData.durationDays || null,
              createdFromTemplate: daoType,
              treasuryType,
              customTokenAddress: daoData.customTokenAddress || null,
              timelockConfig: resolvedTimelock,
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

      // Treasury records are part of the same transaction: a DAO never exists half-built.
      const resolvedAddr = `pending-${daoId}`;
      const currency = treasuryType === 'dual' ? 'CELO' : 'cUSD';
      [vault] = await tx.insert(vaults).values({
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
        address: null,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as any).returning();
      const chainId = Number(process.env.MULTISIG_CHAIN_ID || '42220');
      const chainName = chainId === 42220 ? 'celo' : chainId === 1 ? 'ethereum' : String(chainId);
      [multisig] = await tx.insert(multisigWallets).values({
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
      } as any).returning();
      // The treasury belongs to the DAO and records its deployment state explicitly.
      // Approvals are application-level until the deployment job has read the contract back
      // and marked it deployed.
      await tx.insert(daoTreasuryDeployments).values({
        daoId,
        chainId,
        address: null,
        status: wantOnchain ? 'deployment_pending' : 'not_deployed',
        controlType: 'application_approval',
        requiredSignatures: deployThreshold,
        totalSigners: signers.length,
        legacyMultisigWalletId: multisig.id,
        expectedSigners: wantOnchain ? expectedSigners : null,
        postDeployConfig: wantOnchain ? postDeployConfig : null,
      } as any);
      // signerAddress falls back to the user ID until a verified wallet is linked.
      await tx.insert(multisigSigners).values(signerUsers.map((signer, i) => ({
        multisigWalletId: multisig.id,
        signerAddress: (signer.walletVerifiedAt && signer.walletAddress) || signer.id,
        userId: signer.id,
        signerIndex: i,
        role: i === 0 ? 'lead_signer' : 'signer',
        isActive: true,
        joinedAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date(),
      })) as any);
      await daoAbusePreventionService.recordDaoCreation(
        founderId,
        daoId,
        founder.phoneVerified ? 'phone' : 'wallet',
        tx,
        internalSpawnReference,
      );
      return resDao[0];
      });
      logger.info(`DAO DB record created with ${membershipRows.length} memberships: ${dao.id}`);
    } catch (err: any) {
      if (err instanceof DaoCreationEligibilityError) {
      return res.status(403).json({
        error: err.message,
        code: 'dao_creation_ineligible',
        data: err.check,
      });
      }
      // Postgres unique violation
      const msg = String(err?.message || err || '');
      if (err?.code === '23505' || err?.name === 'DaoNameConflictError' || msg.includes('daos_name_unique_idx') || /unique/i.test(msg)) {
        logger.warn('DAO insertion failed due to unique constraint', formatErrorMeta(err));
        return res.status(409).json({ error: 'DAO name already exists' });
      }

      logger.error('Failed creating DAO record', formatErrorMeta(err));
      return res.status(500).json({ error: 'Failed to create DAO' });
    }

    if (existingSpawn) {
      return res.status(201).json({ success: true, daoId: dao.id });
    }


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

    // Start the deployment job after the response path is committed. A crash here is safe:
    // the pending row is picked up again by recovery at the next boot.
    if (wantOnchain) {
      setImmediate(() => {
        runDeployment(dao.id).catch((err) => logger.error('Treasury deployment run failed', formatErrorMeta(err)));
      });
    }

    // Loan facility and rewards funding need the verified treasury address, so they run in the
    // deployment job after the contract is read back. The report says what is waiting.
    const postDeploySetup: PostDeploySetupReport = { loanFacility: { status: 'skipped' }, rewards: { status: 'skipped' } };
    const pendingReason = wantOnchain
      ? 'Runs after the treasury contract is deployed and verified.'
      : 'No on-chain treasury for this DAO yet.';
    if (postDeployConfig.loanFacility) {
      postDeploySetup.loanFacility = !process.env.STABLECOIN_ADDRESS
        ? { status: 'missing_config', missing: ['STABLECOIN_ADDRESS'] }
        : { status: 'pending_treasury', reason: pendingReason };
    }
    if (rewardsManagerAddress && rewardsInitialFunding > 0) {
      postDeploySetup.rewards = !isAddress(rewardsManagerAddress)
        ? { status: 'failed', error: `Invalid rewardsManagerAddress: ${rewardsManagerAddress}` }
        : { status: 'pending_treasury', reason: pendingReason };
    }

    // ── 9. Respond ──────────────────────────────────────────────────────────

    return res.status(201).json({
      success: true,
      daoId: dao.id,
      daoAddress: dao.id,
      vaultId: vault.id,
      vaultAddress: null,
      treasuryAddress: null,
      treasuryPending: wantOnchain,
      treasuryStatus: wantOnchain ? 'deployment_pending' : 'not_deployed',
      treasuryControl: 'application_approval',
      timelockConfig: resolvedTimelock,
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

// Per-founder limit on creation attempts. Falls back to a per-process counter when
// Redis is unavailable, so DAO creation never stops because of the limiter.
const localAttempts = new Map<string, { count: number; resetAt: number }>();
async function creationAttemptsExceeded(founderId: string): Promise<boolean> {
  const limit = 10;
  const windowSeconds = 3600;
  try {
    return (await redis.incrWithExpiry(`dao-create-lookups:${founderId}`, windowSeconds)) > limit;
  } catch {
    const now = Date.now();
    const entry = localAttempts.get(founderId);
    if (!entry || entry.resetAt < now) {
      localAttempts.set(founderId, { count: 1, resetAt: now + windowSeconds * 1000 });
      return false;
    }
    entry.count += 1;
    return entry.count > limit;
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

function getDaoCapabilities(daoType: CanonicalDaoType) {
  return {
    supportsRotation: daoType === 'merryGoRound',
    supportsTimeBoundedCampaign: daoType === 'harambee' || daoType === 'shortTerm',
    supportsYieldStrategies: daoType === 'savings' || daoType === 'investment',
    supportsMultisigTreasury: true,
  };
}
