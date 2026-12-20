/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * V1 DAO Treasury - Unified Multisig Flow (End-to-End)
 * ═══════════════════════════════════════════════════════════════════════════════
 * 
 * Complete multisig lifecycle: REGISTER → PROPOSE → SIGN → EXECUTE or CANCEL
 * 
 * Endpoints:
 *   POST   /v1/daos/:daoId/treasury/multisig/create          → Verify/register deployed treasury
 *   GET    /v1/daos/:daoId/treasury/multisig/config          → Fetch multisig configuration
 *   POST   /v1/daos/:daoId/treasury/multisig/propose          → Propose withdrawal/transfer
 *   GET    /v1/daos/:daoId/treasury/multisig/approvals        → List pending approvals
 *   POST   /v1/daos/:daoId/treasury/multisig/:approvalId/reject → Verify on-chain cancellation
 *   POST   /v1/daos/:daoId/treasury/multisig/:approvalId/sign → Sign approval
 *   POST   /v1/daos/:daoId/treasury/multisig/:approvalId/execute → Execute after timelock
 *   GET    /v1/daos/:daoId/treasury/multisig/signers          → List authorized signers
 * 
 * Auth & Guards:
 *   - authenticate: User session required
 *   - daoMembershipGuard: Must be DAO member
 *   - treasuryAdminGuard: POST/write ops → admin/elder role
 *   - advancedModeGuard: Optional — for advanced treasury features
 * 
 * STATE → SYSTEM → SURFACE Pattern:
 *   STATE:   pending_approvals, multisig_config, signer_list (db + on-chain)
 *   SYSTEM:  /v1/daos/:daoId/treasury/multisig/* (this router)
 *   SURFACE: Okedi Treasury Workspace (TreasuryPage, ApprovalPanel, SignerFlow)
 * 
 * Contract Integration:
 *   - ChamaTreasury (on-chain):
 *     - createProposal(recipient, amount, reason)
 *     - confirmProposal(proposalId)
 *     - executeProposal(proposalId)
 *   - User transactions are signed by connected browser wallets and verified by the backend
 *   - Events emitted & logged to db for audit trail
 */

import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import { ethers } from 'ethers';
import { db } from '../../../../../db';
import { eq, and, inArray, sql } from 'drizzle-orm';
import { authenticate } from '../../../../../auth';
import { rateLimitPerUser } from '../../../../../middleware/rateLimit';
import {
  treasuryMultisigCreateLimiter,
  treasuryMultisigProposeLimiter,
  treasuryMultisigSignLimiter,
  treasuryMultisigExecuteLimiter,
  treasuryMultisigReadLimiter
} from '../../../../../middleware/rateLimiter';
import { logConsolidatedAuditEvent } from '../../../../../services/auditConsolidated';
import { treasuryMultisigService } from '../../../../../services/treasuryMultisigService';
import {
  DAO_TIMELOCK_PRESETS,
  resolveChamaTimelockConfig,
  TimelockConfigValidationError,
  type ChamaTimelockInput,
} from '../../../../../config/treasuryTimelockConfig';
import {
  daos,
  daoMemberships,
  daoTreasuryDeployments,
  multisigWallets,
  multisigSigners,
  treasuryMultisigTransactions,
  wallets,
} from '../../../../../../shared/schema';
import { AppError, ValidationError, NotFoundError } from '../../../../../middleware/errorHandler';
import advancedModeGuard from '../../../../../middleware/advancedModeGuard';
import featureGate from '../../../../../middleware/featureGate';
import { TreasuryOnchainService, treasuryOnchainService } from '../../../../../services/treasuryOnchainService';
// ────────────────────────────────────────────────────────────────────────────────
// GUARDS & MIDDLEWARE
// ────────────────────────────────────────────────────────────────────────────────

/**
 * daoMembershipGuard: Verify user is member of the DAO
 */
async function daoMembershipGuard(
  req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    const { daoId } = req.params;
    const userId = (req as any).user?.id;

    if (!userId) {
      return res.status(401).json({ error: 'Not authenticated' });
    }

    // Check if user is DAO member
    const membership = await db.query.daoMemberships.findFirst({
      where: and(
        eq(daoMemberships.daoId, daoId),
        eq(daoMemberships.userId, userId),
        eq(daoMemberships.status, 'approved'),
        eq(daoMemberships.isBanned, false)
      ),
    });

    if (!membership) {
      return res.status(403).json({
        error: 'Not a member of this DAO',
      });
    }

    (req as any).membershipRole = membership.role; // Store for later checks
    next();
  } catch (error) {
    console.error('DAO membership check failed:', error);
    res.status(500).json({ error: 'Membership verification failed' });
  }
}

/**
 * treasuryAdminGuard: Verify user is admin or elder in the DAO
 * (Applied to write operations)
 */
async function treasuryAdminGuard(
  req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    const role = (req as any).membershipRole;

    // Allow admin, creator, or elder roles
    const ADMIN_ROLES = ['admin', 'creator', 'elder', 'owner'];
    if (!ADMIN_ROLES.includes(role)) {
      return res.status(403).json({
        error: 'Insufficient permissions: admin or elder role required',
      });
    }

    next();
  } catch (error) {
    console.error('Treasury admin guard failed:', error);
    res.status(500).json({ error: 'Permission check failed' });
  }
}

/**
 * sessionValidation: Ensure session is active & not expired
 */
async function sessionValidation(
  req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    const sessionId = (req as any).sessionId;
    if (!sessionId) {
      return res.status(401).json({ error: 'No active session' });
    }
    next();
  } catch (error) {
    res.status(401).json({ error: 'Session validation failed' });
  }
}

const router = express.Router({ mergeParams: true });

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function matchesProposalRecord(
  approval: typeof treasuryMultisigTransactions.$inferSelect,
  metadata: Record<string, unknown>,
  proposal: Awaited<ReturnType<typeof treasuryOnchainService.getProposalState>>,
  decimals: number
): boolean {
  const proposedBy = metadata.proposedByAddress ?? metadata.proposerAddress;
  if (typeof proposedBy !== 'string' || proposal.proposedBy.toLowerCase() !== proposedBy.toLowerCase()) {
    return false;
  }

  if (metadata.proposalKind === 'ADMIN') {
    return proposal.recipient.toLowerCase() === ethers.ZeroAddress.toLowerCase() &&
      BigInt(proposal.amount) === 0n &&
      proposal.reason === approval.purpose;
  }

  const recipient = approval.recipient;
  return proposal.proposalType === 0 &&
    typeof recipient === 'string' &&
    proposal.recipient.toLowerCase() === recipient.toLowerCase() &&
    BigInt(proposal.amount) === BigInt(TreasuryOnchainService.parseAmount(approval.amount, decimals)) &&
    proposal.reason === approval.purpose;
}

// ════════════════════════════════════════════════════════════════════════════════
// UNIFIED MULTISIG FLOW
// ════════════════════════════════════════════════════════════════════════════════

/**
 * POST /v1/daos/:daoId/treasury/multisig/create
 * 
 * Register the DAO's already deployed ChamaTreasury after verifying its on-chain
 * signer set and threshold. This route never fabricates or simulates a wallet.
 * 
 * Body:
 * {
 *   signers: string[];              // wallet addresses to verify against deployed contract
 *   requiredSignatures: number;     // threshold (e.g., 2 of 3)
 *   chainId?: number;               // must match the deployed contract's chain
 *   simulation?: boolean;           // simulation requests are rejected
 * }
 * 
 * Response:
 * {
 *   success: boolean;
 *   multisigId: string;             // off-chain tracking ID
 *   multisigAddress: string;        // on-chain contract address (if deployed)
 *   signers: string[];
 *   requiredSignatures: number;
 *   chainId: number;
 *   createdAt: string;
 *   createdBy: string;
 *   status: 'deployed';
 * }
 */
router.post(
  '/create',
  authenticate,
  featureGate('treasury.multisig'),
  daoMembershipGuard,
  treasuryAdminGuard,
  treasuryMultisigCreateLimiter,
  async (req: Request, res: Response) => {
    try {
      const { daoId } = req.params;
      const userId = (req as any).user?.id;
      const { signers, requiredSignatures, chainId, simulation = false, contractAddress } = req.body;

      const dao = await db.query.daos.findFirst({ where: eq(daos.id, daoId) });
      if (!dao) {
        return res.status(404).json({ success: false, error: 'DAO not found' });
      }
      if (simulation) {
        return res.status(400).json({ success: false, error: 'Simulation multisig wallets are not supported' });
      }
      if (!Array.isArray(signers) || signers.length < 2 ||
          signers.some((signer: unknown) => typeof signer !== 'string' || !/^0x[a-fA-F0-9]{40}$/.test(signer))) {
        return res.status(400).json({ success: false, error: 'Provide at least two valid on-chain signer addresses' });
      }
      if (!Number.isSafeInteger(requiredSignatures) ||
          requiredSignatures < 2 || requiredSignatures > signers.length) {
        return res.status(400).json({ success: false, error: 'Required signatures must be between 2 and the signer count' });
      }
      if (new Set(signers.map((signer: string) => signer.toLowerCase())).size !== signers.length) {
        return res.status(400).json({ success: false, error: 'Signer addresses must be unique' });
      }
      if (contractAddress !== undefined && typeof contractAddress !== 'string') {
        return res.status(400).json({ success: false, error: 'Invalid contract address' });
      }
      if (!dao.chamaTreasuryAddress || !/^0x[a-fA-F0-9]{40}$/.test(dao.chamaTreasuryAddress)) {
        return res.status(409).json({ success: false, error: 'Deploy the DAO ChamaTreasury before registering its multisig' });
      }
      if (contractAddress && contractAddress.toLowerCase() !== dao.chamaTreasuryAddress.toLowerCase()) {
        return res.status(409).json({ success: false, error: "Only the DAO's registered ChamaTreasury can be used" });
      }

      const [runtimeConfig, network] = await Promise.all([
        treasuryOnchainService.getTreasuryRuntimeConfig(dao.chamaTreasuryAddress),
        treasuryOnchainService.getNetworkInfo(),
      ]);
      if (chainId !== undefined && Number(chainId) !== network.chainId) {
        return res.status(409).json({ success: false, error: 'Requested chain does not match the deployed treasury chain' });
      }
      const onChainSigners = runtimeConfig.signers.map((signer) => signer.toLowerCase()).sort();
      const requestedSigners = signers.map((signer: string) => signer.toLowerCase()).sort();
      if (
        runtimeConfig.requiredSignatures !== requiredSignatures ||
        onChainSigners.length !== requestedSigners.length ||
        onChainSigners.some((signer, index) => signer !== requestedSigners[index])
      ) {
        return res.status(409).json({ success: false, error: 'Requested signer set or threshold does not match the deployed treasury contract' });
      }

      const chain = network.chainId === 42220
        ? 'celo'
        : network.chainId === 44787
          ? 'celo-alfajores'
          : String(network.chainId);
      const registration = await db.transaction(async (tx) => {
        const [lockedDao] = await tx.select({ chamaTreasuryAddress: daos.chamaTreasuryAddress })
          .from(daos)
          .where(eq(daos.id, daoId))
          .for('update')
          .limit(1);
        if (
          !lockedDao?.chamaTreasuryAddress ||
          lockedDao.chamaTreasuryAddress.toLowerCase() !== dao.chamaTreasuryAddress!.toLowerCase()
        ) {
          return { kind: 'conflict' as const, error: 'DAO treasury contract changed during registration' };
        }

        const [daoWallet] = await tx.select({ id: wallets.id })
          .from(wallets)
          .where(and(
            eq(wallets.daoId, daoId),
            eq(wallets.isActive, true),
            sql`lower(${wallets.address}) = lower(${dao.chamaTreasuryAddress})`
          ))
          .limit(1);
        if (!daoWallet) {
          return { kind: 'conflict' as const, error: 'Deployed treasury has no active DAO wallet record' };
        }

        const [activeMultisig] = await tx.select()
          .from(multisigWallets)
          .where(and(
            eq(multisigWallets.daoId, daoId),
            eq(multisigWallets.isActive, true)
          ))
          .limit(1);
        if (activeMultisig) {
          if (activeMultisig.contractAddress.toLowerCase() !== dao.chamaTreasuryAddress!.toLowerCase()) {
            return { kind: 'conflict' as const, error: 'DAO already has a different active treasury multisig' };
          }
          if (
            activeMultisig.chainId !== network.chainId ||
            activeMultisig.requiredSignatures !== runtimeConfig.requiredSignatures ||
            activeMultisig.totalSigners !== runtimeConfig.signers.length
          ) {
            return { kind: 'conflict' as const, error: 'Registered multisig metadata differs from the deployed treasury' };
          }
          return { kind: 'success' as const, multisig: activeMultisig, created: false };
        }

        const [historicalMultisig] = await tx.select()
          .from(multisigWallets)
          .where(and(
            eq(multisigWallets.daoId, daoId),
            sql`lower(${multisigWallets.contractAddress}) = lower(${dao.chamaTreasuryAddress})`
          ))
          .limit(1);
        if (historicalMultisig) {
          return {
            kind: 'conflict' as const,
            error: historicalMultisig.isActive
              ? 'Registered multisig metadata differs from the deployed treasury'
              : 'Registered treasury multisig is inactive',
          };
        }

        const [registered] = await tx.insert(multisigWallets)
          .values({
            walletId: daoWallet.id,
            daoId,
            contractAddress: dao.chamaTreasuryAddress!,
            chain,
            chainId: network.chainId,
            requiredSignatures: runtimeConfig.requiredSignatures,
            totalSigners: runtimeConfig.signers.length,
            walletStandard: 'chama',
            isActive: true,
          })
          .returning();
        for (const [signerIndex, signerAddress] of runtimeConfig.signers.entries()) {
          const [linkedWallet] = await tx.select({ userId: wallets.userId })
            .from(wallets)
            .where(and(
              eq(wallets.daoId, daoId),
              eq(wallets.isActive, true),
              sql`lower(${wallets.address}) = lower(${signerAddress})`
            ))
            .limit(1);
          await tx.insert(multisigSigners).values({
            multisigWalletId: registered.id,
            userId: linkedWallet?.userId ?? null,
            signerAddress,
            signerIndex,
            role: signerIndex === 0 ? 'lead_signer' : 'signer',
            isActive: true,
          });
        }
        return { kind: 'success' as const, multisig: registered, created: true };
      });

      if (registration.kind === 'conflict') {
        return res.status(409).json({ success: false, error: registration.error });
      }
      const { multisig } = registration;
      const alreadyRegistered = !registration.created;

      await logConsolidatedAuditEvent({
        dao_id: daoId,
        user_id: userId,
        action: 'multisig_onchain_contract_registered',
        severity: 'high',
        details: {
          multisigWalletId: multisig.id,
          contractAddress: multisig.contractAddress,
          chainId: network.chainId,
          signersCount: runtimeConfig.signers.length,
          requiredSignatures: runtimeConfig.requiredSignatures,
        }
      } as any);

      res.status(alreadyRegistered ? 200 : 201).json({
        success: true,
        multisigId: multisig.id,
        multisigAddress: multisig.contractAddress,
        signers: runtimeConfig.signers,
        requiredSignatures: runtimeConfig.requiredSignatures,
        chainId: network.chainId,
        createdAt: multisig.createdAt?.toISOString() ?? new Date().toISOString(),
        createdBy: userId,
        status: 'deployed',
      });
    } catch (error: any) {
      console.error('Multisig create error:', error);
      const databaseError = error as { code?: string; constraint?: string };
      if (
        databaseError.code === '23505' &&
        [
          'multisig_wallets_one_active_per_dao_uq',
          'multisig_wallets_contract_address_unique',
          'multisig_wallets_wallet_id_unique',
        ].includes(databaseError.constraint || '')
      ) {
        return res.status(409).json({
          success: false,
          error: 'DAO treasury multisig is already registered; refresh the configuration and retry',
        });
      }
      await logConsolidatedAuditEvent({
        dao_id: req.params.daoId,
        user_id: (req as any).user?.id,
        action: 'multisig_create_failed',
        severity: 'high',
        details: { error: error?.message },
      } as any);
      res.status(500).json({ error: 'Failed to create multisig' });
    }
  }
);

/**
 * GET /v1/daos/:daoId/treasury/multisig/config
 * 
 * Fetch current multisig configuration for the DAO.
 * Accessible by all DAO members.
 */
router.get(
  '/config',
  authenticate,
  featureGate('treasury.multisig'),
  daoMembershipGuard,
  treasuryMultisigReadLimiter,
  async (req: Request, res: Response) => {
    try {
      const { daoId } = req.params;

      // Fetch multisig configuration from DAO record
      const dao = await db.query.daos.findFirst({ where: eq(daos.id, daoId) });
      if (!dao) return res.status(404).json({ success: false, error: 'DAO not found' });

      if (!dao.chamaTreasuryAddress) {
        return res.json({
          success: true,
          daoId,
          userRole: (req as any).membershipRole,
          config: {
            configured: false,
            multisigEnabled: false,
            chamaTreasuryAddress: null,
            mode: null,
            stablecoin: null,
            chainId: null,
            requiredApprovals: 0,
            totalSigners: 0,
          },
        });
      }

      const [runtimeConfig, network] = await Promise.all([
        treasuryOnchainService.getTreasuryRuntimeConfig(dao.chamaTreasuryAddress),
        treasuryOnchainService.getNetworkInfo(),
      ]);
      const smallLimitCusd = runtimeConfig.smallTransferLimit !== null
        ? Number(ethers.formatUnits(runtimeConfig.smallTransferLimit, runtimeConfig.stablecoinDecimals))
        : null;
      const config = {
        configured: true,
        multisigEnabled: !!dao.treasuryMultisigEnabled,
        chamaTreasuryAddress: dao.chamaTreasuryAddress,
        daoType: dao.daoType,
        mode: runtimeConfig.mode === 1 ? 'LIVE_VAULT' : 'LEDGER_ONLY',
        stablecoin: runtimeConfig.stablecoin,
        chainId: network.chainId,
        requiredApprovals: runtimeConfig.requiredSignatures,
        totalSigners: runtimeConfig.signers.length,
        smallTransferLimitWei: runtimeConfig.smallTransferLimit,
        smallTransferLimitCusd: smallLimitCusd,
        smallTransferDelaySeconds: runtimeConfig.smallTransferDelay,
        largeTransferDelaySeconds: runtimeConfig.largeTransferDelay,
        timelockPresets: DAO_TIMELOCK_PRESETS,
      };

      res.json({ success: true, daoId, userRole: (req as any).membershipRole, config });
    } catch (error) {
      console.error('Config fetch error:', error);
      res.status(500).json({ error: 'Failed to fetch multisig config' });
    }
  }
);

/**
 * GET /v1/daos/:daoId/treasury/multisig/timelocks/presets
 * Return all Chama timelock presets and current DAO pot/timelock state.
 */
router.get(
  '/timelocks/presets',
  authenticate,
  featureGate('treasury.multisig'),
  daoMembershipGuard,
  treasuryMultisigReadLimiter,
  async (req: Request, res: Response) => {
    try {
      const { daoId } = req.params;
      const dao = await db.query.daos.findFirst({ where: eq(daos.id, daoId) });
      if (!dao) return res.status(404).json({ success: false, error: 'DAO not found' });

      let currentOnchain: {
        smallTransferLimitWei: string | null;
        smallTransferLimitCusd: number | null;
        smallTransferDelaySeconds: number | null;
        largeTransferDelaySeconds: number | null;
      } | null = null;

      if (dao.chamaTreasuryAddress) {
        const runtime = await treasuryOnchainService.getTreasuryRuntimeConfig(dao.chamaTreasuryAddress);
        currentOnchain = {
          smallTransferLimitWei: runtime.smallTransferLimit,
          smallTransferLimitCusd: runtime.smallTransferLimit !== null
            ? Number(ethers.formatUnits(runtime.smallTransferLimit, runtime.stablecoinDecimals))
            : null,
          smallTransferDelaySeconds: runtime.smallTransferDelay,
          largeTransferDelaySeconds: runtime.largeTransferDelay,
        };
      }

      return res.json({
        success: true,
        daoId,
        daoType: dao.daoType,
        currentOnchain,
        presets: DAO_TIMELOCK_PRESETS,
      });
    } catch (error) {
      console.error('Timelock presets fetch error:', error);
      return res.status(500).json({ success: false, error: 'Failed to load timelock presets' });
    }
  }
);

/**
 * POST /v1/daos/:daoId/treasury/multisig/timelocks/prepare
 * Resolve custom timelocks (preset, % of pot/target, or explicit KES/cUSD) and prepare
 * an unsigned ChamaTreasury.proposeAdmin(SET_TIMELOCKS, ...) transaction for the signer's wallet.
 */
router.post(
  '/timelocks/prepare',
  authenticate,
  featureGate('treasury.multisig'),
  daoMembershipGuard,
  treasuryAdminGuard,
  treasuryMultisigProposeLimiter,
  async (req: Request, res: Response) => {
    try {
      const { daoId } = req.params;
      const userId = (req as any).user?.id;
      const body = (req.body || {}) as ChamaTimelockInput & { reason?: string; proposerAddress?: string };

      const dao = await db.query.daos.findFirst({ where: eq(daos.id, daoId) });
      if (!dao) return res.status(404).json({ success: false, error: 'DAO not found' });
      if (!dao.chamaTreasuryAddress) {
        return res.status(409).json({ success: false, error: 'Deploy the DAO ChamaTreasury before updating timelocks' });
      }

      const [runtimeConfig, network] = await Promise.all([
        treasuryOnchainService.getTreasuryRuntimeConfig(dao.chamaTreasuryAddress),
        treasuryOnchainService.getNetworkInfo(),
      ]);

      let fallbackPotCusd: number | undefined;
      if (body.smallTransferMode === 'percent_of_target' && !body.targetAmountCusd && !body.targetAmountKes && !body.currentPotCusd) {
        const rawBal = await treasuryOnchainService.getTreasuryStablecoinBalance(dao.chamaTreasuryAddress).catch(() => '0');
        const onchainBalCusd = Number(ethers.formatUnits(rawBal, await treasuryOnchainService.getTreasuryDecimals(dao.chamaTreasuryAddress)));
        const dbBalCusd = Number(dao.treasuryBalance || 0);
        fallbackPotCusd = onchainBalCusd > 0 ? onchainBalCusd : dbBalCusd > 0 ? dbBalCusd : undefined;
      }

      const resolved = await resolveChamaTimelockConfig(
        {
          ...body,
          ...(fallbackPotCusd !== undefined && { currentPotCusd: fallbackPotCusd }),
        },
        { daoType: dao.daoType || 'savings' }
      );

      if (body.proposerAddress !== undefined) {
        if (!/^0x[a-fA-F0-9]{40}$/.test(body.proposerAddress)) {
          return res.status(400).json({ success: false, error: 'Invalid proposerAddress' });
        }
        if (!runtimeConfig.signers.some(s => s.toLowerCase() === body.proposerAddress!.toLowerCase())) {
          return res.status(403).json({ success: false, error: 'proposerAddress is not an authorized treasury signer' });
        }
      }

      const reason = (body.reason && body.reason.trim())
        || `Update timelocks: <= ${resolved.smallTransferLimitCusd} cUSD (${Math.round(resolved.smallTransferDelaySeconds / 3600)}h / ${Math.round(resolved.largeTransferDelaySeconds / 3600)}h)`;

      const preparedTx = treasuryOnchainService.prepareSetTimelocksTransaction(
        dao.chamaTreasuryAddress,
        {
          smallTransferLimitWei: resolved.smallTransferLimitWei,
          smallTransferDelaySeconds: resolved.smallTransferDelaySeconds,
          largeTransferDelaySeconds: resolved.largeTransferDelaySeconds,
          reason,
        }
      );

      await logConsolidatedAuditEvent({
        dao_id: daoId,
        user_id: userId,
        action: 'multisig_timelocks_prepared',
        severity: 'high',
        details: { resolved, reason, chainId: network.chainId },
      } as any);

      return res.json({
        success: true,
        daoId,
        chainId: network.chainId,
        treasuryAddress: dao.chamaTreasuryAddress,
        resolvedConfig: resolved,
        reason,
        transaction: preparedTx,
      });
    } catch (error: any) {
      if (error instanceof TimelockConfigValidationError || error instanceof ValidationError) {
        return res.status(400).json({ success: false, error: error.message });
      }
      console.error('Timelocks prepare error:', error);
      return res.status(500).json({ success: false, error: 'Failed to prepare timelock update' });
    }
  }
);

/**
 * POST /v1/daos/:daoId/treasury/multisig/timelocks/record
 * Verify an on-chain proposeAdmin(SET_TIMELOCKS) transaction and register it in approvals
 * so co-signers can confirm and execute it after largeTransferDelay.
 */
router.post(
  '/timelocks/record',
  authenticate,
  featureGate('treasury.multisig'),
  daoMembershipGuard,
  treasuryAdminGuard,
  treasuryMultisigProposeLimiter,
  async (req: Request, res: Response) => {
    try {
      const { daoId } = req.params;
      const userId = (req as any).user?.id;
      const {
        transactionHash,
        proposerAddress,
        smallTransferLimitWei,
        smallTransferDelaySeconds,
        largeTransferDelaySeconds,
        reason,
        resolvedConfig,
      } = req.body as {
        transactionHash?: string;
        proposerAddress?: string;
        smallTransferLimitWei?: string;
        smallTransferDelaySeconds?: number;
        largeTransferDelaySeconds?: number;
        reason?: string;
        resolvedConfig?: Record<string, unknown>;
      };

      if (
        typeof transactionHash !== 'string' ||
        typeof proposerAddress !== 'string' ||
        typeof smallTransferLimitWei !== 'string' ||
        !Number.isFinite(Number(smallTransferDelaySeconds)) ||
        !Number.isFinite(Number(largeTransferDelaySeconds)) ||
        typeof reason !== 'string' ||
        !reason.trim()
      ) {
        return res.status(400).json({
          success: false,
          error: 'transactionHash, proposerAddress, smallTransferLimitWei, smallTransferDelaySeconds, largeTransferDelaySeconds, and reason are required',
        });
      }

      const [dao, activeWallet] = await Promise.all([
        db.query.daos.findFirst({ where: eq(daos.id, daoId) }),
        db.select()
          .from(multisigWallets)
          .where(and(eq(multisigWallets.daoId, daoId), eq(multisigWallets.isActive, true)))
          .limit(1)
          .then(rows => rows[0]),
      ]);
      if (!dao || !dao.chamaTreasuryAddress) {
        return res.status(404).json({ success: false, error: 'Deployed DAO treasury not found' });
      }
      if (!activeWallet) {
        return res.status(409).json({ success: false, error: 'Treasury multisig wallet is not registered' });
      }

      const userWallets = await db.select({ address: wallets.address })
        .from(wallets)
        .where(and(eq(wallets.userId, userId), eq(wallets.isActive, true)));
      if (!userWallets.some(w => w.address.toLowerCase() === proposerAddress.toLowerCase())) {
        return res.status(403).json({ success: false, error: 'proposerAddress is not linked to the authenticated user' });
      }

      const verified = await treasuryOnchainService.verifyAdminTimelockProposalCreated(
        dao.chamaTreasuryAddress,
        transactionHash,
        {
          smallTransferLimitWei,
          smallTransferDelaySeconds: Number(smallTransferDelaySeconds),
          largeTransferDelaySeconds: Number(largeTransferDelaySeconds),
          reason,
          proposedBy: proposerAddress,
        }
      );

      const approvalId = crypto.randomUUID();
      const [inserted] = await db.insert(treasuryMultisigTransactions).values({
        id: approvalId,
        daoId,
        multisigWalletId: activeWallet.id,
        transactionType: 'admin_timelock_update',
        amount: '0',
        currency: 'cUSD',
        recipient: ethers.ZeroAddress,
        purpose: reason,
        proposedBy: userId,
        requiredSignatures: Number(verified.requiredApprovals),
        currentSignatures: Number(verified.confirmations),
        status: Number(verified.confirmations) >= Number(verified.requiredApprovals) ? 'approved' : 'submitted',
        submittedAt: new Date(),
        submittedTxHash: verified.transactionHash,
        expiresAt: new Date((Number(verified.executableAfter) + 7 * 86400) * 1000),
        signers: [{
          userId,
          address: verified.proposedBy,
          signedAt: new Date().toISOString(),
          transactionHash: verified.transactionHash,
        }],
        metadata: {
          proposalKind: 'ADMIN',
          adminAction: 'SET_TIMELOCKS',
          onChainProposalId: verified.proposalId,
          proposalTxHash: verified.transactionHash,
          proposedByAddress: verified.proposedBy,
          timelockConfig: resolvedConfig ?? {
            smallTransferLimitWei,
            smallTransferDelaySeconds: Number(smallTransferDelaySeconds),
            largeTransferDelaySeconds: Number(largeTransferDelaySeconds),
          },
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      } as any).returning();

      await logConsolidatedAuditEvent({
        dao_id: daoId,
        user_id: userId,
        action: 'multisig_timelocks_proposal_created',
        severity: 'critical',
        details: {
          approvalId: inserted.id,
          onChainProposalId: verified.proposalId,
          transactionHash: verified.transactionHash,
          smallTransferLimitWei,
          smallTransferDelaySeconds,
          largeTransferDelaySeconds,
        },
      } as any);

      return res.status(201).json({
        success: true,
        approvalId: inserted.id,
        onChainProposalId: verified.proposalId,
        transaction: inserted,
      });
    } catch (error: any) {
      if (error instanceof AppError) {
        return res.status(error.statusCode).json({ success: false, error: error.message });
      }
      console.error('Timelocks record error:', error);
      return res.status(500).json({ success: false, error: 'Failed to verify and record timelock proposal' });
    }
  }
);

/**
 * POST /v1/daos/:daoId/treasury/multisig/propose
 * 
 * Propose a treasury withdrawal / transfer.
 * Initiates the multisig approval workflow.
 * 
 * Body:
 * {
 *   recipient: string;              // wallet address
 *   amount: string;                 // in stablecoin (e.g., cUSD)
 *   purpose: string;                // reason (required for audit)
 *   proposedBy?: string;            // defaults to current user
 * }
 * 
 * Response:
 * {
 *   success: boolean;
 *   approvalId: string;
 *   status: 'pending';
 *   requiredSignatures: number;
 *   currentSignatures: 0;
 *   expiresAt: string;
 * }
 */
router.post(
  '/propose',
  authenticate,
  featureGate('treasury.multisig'),
  daoMembershipGuard,
  treasuryAdminGuard,
  treasuryMultisigProposeLimiter,
  async (req: Request, res: Response) => {
    try {
      const { daoId } = req.params;
      const userId = (req as any).user?.id;
      const { recipient, amount, purpose, proposalId, proposerAddress } = req.body;

      if (!recipient || !amount || !purpose) {
        return res.status(400).json({
          error: 'recipient, amount, and purpose required',
        });
      }
      if (proposalId !== undefined &&
          (typeof proposalId !== 'string' ||
           !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(proposalId))) {
        return res.status(400).json({ success: false, error: 'proposalId must be a valid UUID when linking an approved execution' });
      }
      if (proposerAddress !== undefined &&
          (typeof proposerAddress !== 'string' || !/^0x[a-fA-F0-9]{40}$/.test(proposerAddress))) {
        return res.status(400).json({ success: false, error: 'proposerAddress must be a valid wallet address' });
      }

      // Delegate to treasuryMultisigService for core business logic
      try {
        if (typeof amount !== 'string' && typeof amount !== 'number') {
          return res.status(400).json({ success: false, error: 'Invalid amount' });
        }
        const amountText = typeof amount === 'string' ? amount.trim() : amount.toFixed(2);
        if (!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(amountText) || Number(amountText) <= 0) {
          return res.status(400).json({ success: false, error: 'Amount must be positive with at most 2 decimal places' });
        }

        const tx = await treasuryMultisigService.proposeWithdrawal(
          daoId,
          userId,
          amountText,
          recipient,
          purpose,
          typeof req.body.currency === 'string' ? req.body.currency : 'cUSD',
          proposalId,
          proposerAddress,
        );

        await logConsolidatedAuditEvent({
          dao_id: daoId,
          user_id: userId,
          action: 'multisig_proposal_created',
          severity: 'high',
          details: { recipient, amount: amountText, purpose, proposalId }
        } as any);

        res.status(201).json({ success: true, transaction: tx });
      } catch (err: any) {
        console.error('Proposal create error:', err);
        if (err instanceof ValidationError) return res.status(400).json({ success: false, error: err.message });
        if (err instanceof NotFoundError) return res.status(404).json({ success: false, error: err.message });
        await logConsolidatedAuditEvent({ dao_id: daoId, user_id: userId, action: 'multisig_proposal_failed', severity: 'high', details: { error: err?.message } } as any);
        return res.status(500).json({ success: false, error: 'Failed to create proposal' });
      }
    } catch (error: any) {
      console.error('Proposal create error:', error);
      res.status(500).json({ error: 'Failed to create proposal' });
    }
  }
);

/**
 * GET /v1/daos/:daoId/treasury/multisig/approvals
 * 
 * List all pending and completed multisig approvals.
 * Query params:
 *   - status: 'pending' | 'approved' | 'executed' | 'rejected' | 'expired'
 *   - limit: 50 (default)
 *   - offset: 0 (default)
 */
router.get(
  '/approvals',
  authenticate,
  featureGate('treasury.multisig'),
  daoMembershipGuard,
  rateLimitPerUser('treasury-multisig-approvals-list', 30, '1min'),
  async (req: Request, res: Response) => {
    try {
      const { daoId } = req.params;
      const { status, limit = 50, offset = 0 } = req.query;

      // Use service to fetch transactions/approvals
      try {
        const l = Math.min(parseInt(limit as string || '50'), 200);
        const o = Math.max(parseInt(offset as string || '0'), 0);

        const validStatuses = ['pending', 'submitted', 'approved', 'executed', 'rejected', 'expired'];
        if (status && !validStatuses.includes(status as string)) {
          return res.status(400).json({ success: false, error: 'Invalid approval status filter' });
        }
        const approvals = await treasuryMultisigService.getTransactions(
          daoId,
          status as string | undefined,
          l,
          o
        );

        res.json({
          success: true,
          daoId,
          approvals,
          pagination: {
            limit: l,
            offset: o,
            total: approvals.length,
          },
        });
      } catch (err: any) {
        console.error('Approvals list error:', err);
        if (err instanceof AppError) return res.status(err.statusCode).json({ success: false, error: err.message });
        return res.status(500).json({ success: false, error: 'Failed to fetch approvals' });
      }
    } catch (error) {
      console.error('Approvals list error:', error);
      res.status(500).json({ error: 'Failed to fetch approvals' });
    }
  }
);

router.get(
  '/pending',
  authenticate,
  featureGate('treasury.multisig'),
  daoMembershipGuard,
  rateLimitPerUser('treasury-multisig-pending-list', 30, '1min'),
  async (req: Request, res: Response) => {
    try {
      const approvals = await treasuryMultisigService.getPendingApprovals(req.params.daoId);
      return res.json({ success: true, data: { approvals }, approvals });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: 'Failed to fetch pending approvals' });
    }
  }
);

router.get(
  '/:approvalId',
  authenticate,
  featureGate('treasury.multisig'),
  daoMembershipGuard,
  async (req: Request, res: Response) => {
    const { daoId, approvalId } = req.params;
    const [approval] = await db.select()
      .from(treasuryMultisigTransactions)
      .where(and(
        eq(treasuryMultisigTransactions.id, approvalId),
        eq(treasuryMultisigTransactions.daoId, daoId),
      ))
      .limit(1);
    if (!approval) return res.status(404).json({ success: false, error: 'Approval not found' });
    const [wallet] = await db.select({
      contractAddress: multisigWallets.contractAddress,
      chainId: multisigWallets.chainId,
    })
      .from(multisigWallets)
      .where(and(
        eq(multisigWallets.id, approval.multisigWalletId),
        eq(multisigWallets.daoId, daoId),
        eq(multisigWallets.isActive, true)
      ))
      .limit(1);
    if (!wallet) return res.status(409).json({ success: false, error: 'Treasury multisig wallet is not registered' });
    return res.json({
      success: true,
      data: {
        ...approval,
        contractAddress: wallet.contractAddress,
        chainId: wallet.chainId,
        onChainProposalId: asRecord(approval.metadata).onChainProposalId ??
          (typeof asRecord(approval.metadata).proposalId === 'string' &&
            /^\d+$/.test(asRecord(approval.metadata).proposalId as string)
            ? asRecord(approval.metadata).proposalId
            : null),
      },
    });
  }
);

router.get(
  '/:approvalId/status',
  authenticate,
  featureGate('treasury.multisig'),
  daoMembershipGuard,
  async (req: Request, res: Response) => {
    const { daoId, approvalId } = req.params;
    const [approval] = await db.select()
      .from(treasuryMultisigTransactions)
      .where(and(
        eq(treasuryMultisigTransactions.id, approvalId),
        eq(treasuryMultisigTransactions.daoId, daoId),
      ))
      .limit(1);
    if (!approval) return res.status(404).json({ success: false, error: 'Approval not found' });
    const metadata = asRecord(approval.metadata);
    const onChainProposalId = metadata.onChainProposalId ??
      (typeof metadata.proposalId === 'string' && /^\d+$/.test(metadata.proposalId)
        ? metadata.proposalId
        : undefined);
    let currentSignatures = Number(approval.currentSignatures || 0);
    let requiredSignatures = Number(approval.requiredSignatures || 0);
    let executableAfter: string | null = null;
    let canExecute = false;
    if (onChainProposalId !== undefined) {
      const [wallet] = await db.select({ contractAddress: multisigWallets.contractAddress })
        .from(multisigWallets)
        .where(and(
          eq(multisigWallets.id, approval.multisigWalletId),
          eq(multisigWallets.daoId, daoId),
          eq(multisigWallets.isActive, true)
        ))
        .limit(1);
      if (wallet) {
        const proposal = await treasuryOnchainService.getProposalState(wallet.contractAddress, String(onChainProposalId));
        if (!matchesProposalRecord(approval, metadata, proposal, await treasuryOnchainService.getTreasuryDecimals(wallet.contractAddress))) {
          return res.status(409).json({ success: false, error: 'On-chain proposal does not match this record' });
        }
        currentSignatures = Number(proposal.confirmations);
        requiredSignatures = Number(proposal.requiredApprovals);
        const runtimeConfig = await treasuryOnchainService.getTreasuryRuntimeConfig(wallet.contractAddress);
        executableAfter = proposal.executableAfter;
        const modeAllowsExecution = metadata.proposalKind === 'ADMIN' || runtimeConfig.mode === 1;
        canExecute = proposal.status === 1 &&
          !proposal.cancelled &&
          modeAllowsExecution &&
          Number(proposal.executableAfter) <= Math.floor(Date.now() / 1000);
      }
    }
    return res.json({
      success: true,
      data: {
        status: approval.status,
        canExecute,
        currentSignatures,
        requiredSignatures,
        signaturesRemaining: Math.max(requiredSignatures - currentSignatures, 0),
        expiresAt: approval.expiresAt,
        executableAfter,
      },
    });
  }
);

router.post(
  '/:approvalId/reject',
  authenticate,
  featureGate('treasury.multisig'),
  daoMembershipGuard,
  treasuryMultisigSignLimiter,
  async (req: Request, res: Response) => {
    const { daoId, approvalId } = req.params;
    const userId = (req as any).user?.id;
    try {
      const { transactionHash } = req.body as { transactionHash?: string };
      if (typeof transactionHash !== 'string') {
        return res.status(400).json({ success: false, error: 'A confirmed on-chain cancellation transactionHash is required' });
      }

      const [approval] = await db.select()
        .from(treasuryMultisigTransactions)
        .where(and(
          eq(treasuryMultisigTransactions.id, approvalId),
          eq(treasuryMultisigTransactions.daoId, daoId),
        ))
        .limit(1);
      if (!approval) return res.status(404).json({ success: false, error: 'Approval not found' });
      if (approval.status !== 'submitted' && approval.status !== 'approved') {
        return res.status(409).json({ success: false, error: `Approval is ${approval.status} and cannot be cancelled` });
      }

      const metadata = asRecord(approval.metadata);
      const onChainProposalId = metadata.onChainProposalId ??
        (typeof metadata.proposalId === 'string' && /^\d+$/.test(metadata.proposalId)
          ? metadata.proposalId
          : undefined);
      if (onChainProposalId === undefined) {
        return res.status(409).json({ success: false, error: 'Approval has no verified on-chain proposal' });
      }

      const [wallet] = await db.select({ contractAddress: multisigWallets.contractAddress })
        .from(multisigWallets)
        .where(and(
          eq(multisigWallets.id, approval.multisigWalletId),
          eq(multisigWallets.daoId, daoId),
          eq(multisigWallets.isActive, true)
        ))
        .limit(1);
      if (!wallet) return res.status(409).json({ success: false, error: 'Treasury multisig wallet is not registered' });
      const proposal = await treasuryOnchainService.getProposalState(
        wallet.contractAddress,
        String(onChainProposalId)
      );
      if (!matchesProposalRecord(approval, metadata, proposal, await treasuryOnchainService.getTreasuryDecimals(wallet.contractAddress))) {
        return res.status(409).json({ success: false, error: 'On-chain proposal does not match this record' });
      }

      const cancellation = await treasuryOnchainService.verifyProposalCancellation(
        wallet.contractAddress,
        transactionHash,
        String(onChainProposalId)
      );
      const userWallets = await db.select({ address: wallets.address })
        .from(wallets)
        .where(and(eq(wallets.userId, userId), eq(wallets.isActive, true)));
      if (!userWallets.some((entry) => entry.address.toLowerCase() === cancellation.cancelledBy.toLowerCase())) {
        return res.status(403).json({ success: false, error: 'Cancellation wallet is not linked to the authenticated user' });
      }

      await db.update(treasuryMultisigTransactions)
        .set({
          status: 'rejected',
          metadata: {
            ...metadata,
            cancellationOnChain: true,
            cancelledByAddress: cancellation.cancelledBy,
            cancellationTxHash: cancellation.transactionHash,
            rejectionReason: typeof req.body?.reason === 'string' ? req.body.reason : null,
          },
          updatedAt: new Date(),
        })
        .where(and(
          eq(treasuryMultisigTransactions.id, approvalId),
          eq(treasuryMultisigTransactions.daoId, daoId),
          inArray(treasuryMultisigTransactions.status, ['submitted', 'approved'])
        ));
      return res.json({
        success: true,
        approvalId,
        status: 'rejected',
        cancelledBy: cancellation.cancelledBy,
        transactionHash: cancellation.transactionHash,
      });
    } catch (error) {
      console.error('On-chain cancellation verification failed:', error);
      if (error instanceof AppError) {
        return res.status(error.statusCode).json({ success: false, error: error.message });
      }
      return res.status(500).json({ success: false, error: 'Failed to verify on-chain cancellation' });
    }
  }
);

router.post(
  '/:approvalId/proposal-submitted',
  authenticate,
  featureGate('treasury.multisig'),
  daoMembershipGuard,
  treasuryAdminGuard,
  treasuryMultisigProposeLimiter,
  async (req: Request, res: Response) => {
    const { daoId, approvalId } = req.params;
    const userId = (req as any).user?.id;
    const { transactionHash } = req.body as { transactionHash?: string };
    if (!userId) return res.status(401).json({ success: false, error: 'Not authenticated' });
    if (typeof transactionHash !== 'string') {
      return res.status(400).json({ success: false, error: 'On-chain proposal transactionHash is required' });
    }

    try {
      const [approval] = await db.select()
        .from(treasuryMultisigTransactions)
        .where(and(
          eq(treasuryMultisigTransactions.id, approvalId),
          eq(treasuryMultisigTransactions.daoId, daoId)
        ))
        .limit(1);
      if (!approval) return res.status(404).json({ success: false, error: 'Approval not found' });

      const [wallet] = await db.select({
        contractAddress: multisigWallets.contractAddress,
        chainId: multisigWallets.chainId,
      })
        .from(multisigWallets)
        .where(and(
          eq(multisigWallets.id, approval.multisigWalletId),
          eq(multisigWallets.daoId, daoId),
          eq(multisigWallets.isActive, true)
        ))
        .limit(1);
      if (!wallet) return res.status(409).json({ success: false, error: 'Treasury multisig wallet is not registered' });

      const metadata = asRecord(approval.metadata);
      if (typeof metadata.proposerAddress !== 'string') {
        return res.status(409).json({ success: false, error: 'Proposal draft has no verified proposer wallet' });
      }
      const userWallets = await db.select({ address: wallets.address })
        .from(wallets)
        .where(and(eq(wallets.userId, userId), eq(wallets.isActive, true)));
      const proposerWallet = userWallets.find(
        (entry) => entry.address.toLowerCase() === String(metadata.proposerAddress).toLowerCase()
      );
      if (!proposerWallet) {
        return res.status(403).json({ success: false, error: 'Proposal wallet is not linked to the authenticated user' });
      }
      const network = await treasuryOnchainService.getNetworkInfo();
      if (network.chainId !== wallet.chainId) {
        return res.status(409).json({ success: false, error: 'Treasury contract is on a different chain' });
      }

      const verified = await treasuryOnchainService.verifyProposalCreated(
        wallet.contractAddress,
        transactionHash,
        {
          recipient: approval.recipient ?? '',
          amount: approval.amount,
          reason: approval.purpose,
          proposedBy: proposerWallet.address,
        }
      );
      const signers = Array.isArray(approval.signers)
        ? approval.signers as Array<Record<string, unknown>>
        : [];
      const independentSigners = signers.filter((signer) =>
        String(signer.address || '').toLowerCase() !== verified.proposedBy.toLowerCase()
      );
      const updatedMetadata = {
        ...metadata,
        onChainProposalId: verified.proposalId,
        proposalTxHash: verified.transactionHash,
        proposedByAddress: verified.proposedBy,
      };
      const [updated] = await db.update(treasuryMultisigTransactions)
        .set({
          status: 'submitted',
          submittedAt: new Date(),
          submittedTxHash: verified.transactionHash,
          currentSignatures: Number(verified.confirmations),
          requiredSignatures: Number(verified.requiredApprovals),
          signers: independentSigners,
          metadata: updatedMetadata,
          updatedAt: new Date(),
        })
        .where(and(
          eq(treasuryMultisigTransactions.id, approvalId),
          eq(treasuryMultisigTransactions.daoId, daoId),
          eq(treasuryMultisigTransactions.status, 'pending')
        ))
        .returning({ id: treasuryMultisigTransactions.id });

      if (!updated) {
        const [current] = await db.select()
          .from(treasuryMultisigTransactions)
          .where(and(
            eq(treasuryMultisigTransactions.id, approvalId),
            eq(treasuryMultisigTransactions.daoId, daoId)
          ))
          .limit(1);
        const currentMetadata = asRecord(current?.metadata);
        if (
          current?.status !== 'submitted' &&
          current?.status !== 'approved' &&
          current?.status !== 'executed'
        ) {
          return res.status(409).json({ success: false, error: 'Proposal draft changed before it could be linked' });
        }
        if (
          currentMetadata.onChainProposalId !== verified.proposalId ||
          current.submittedTxHash !== verified.transactionHash
        ) {
          return res.status(409).json({ success: false, error: 'A different on-chain proposal is already linked' });
        }
      }

      return res.status(202).json({
        success: true,
        approvalId,
        onChainProposalId: verified.proposalId,
        status: 'submitted',
        transactionHash: verified.transactionHash,
      });
    } catch (error) {
      console.error('Proposal submission verification failed:', error);
      if (error instanceof AppError) {
        return res.status(error.statusCode).json({ success: false, error: error.message });
      }
      return res.status(500).json({ success: false, error: 'Failed to verify on-chain proposal' });
    }
  }
);

/**
 * POST /v1/daos/:daoId/treasury/multisig/:approvalId/sign
 * 
 * Sign (approve) a pending multisig proposal.
 * Only signers (admins/elders) can sign.
 * 
 * Body:
 * {
 *   signature?: string;             // optional: signed message
 *   comment?: string;               // optional: signer comment
 * }
 * 
 * Response:
 * {
 *   success: boolean;
 *   approvalId: string;
 *   status: 'pending' | 'approved';
 *   requiredSignatures: number;
 *   currentSignatures: number;
 *   signers: Array<{ address, signed, signedAt }>;
 * }
 */
router.post(
  '/:approvalId/sign',
  authenticate,
  featureGate('treasury.multisig'),
  daoMembershipGuard,
  treasuryMultisigSignLimiter,
  async (req: Request, res: Response) => {
    try {
      const { daoId, approvalId } = req.params;
      const userId = (req as any).user?.id;
      const { transactionHash } = req.body as { transactionHash?: string };
      if (!userId) return res.status(401).json({ success: false, error: 'Not authenticated' });
      if (typeof transactionHash !== 'string') {
        return res.status(400).json({ success: false, error: 'On-chain confirmation transactionHash is required' });
      }

      const [approval] = await db.select()
        .from(treasuryMultisigTransactions)
        .where(and(
          eq(treasuryMultisigTransactions.id, approvalId),
          eq(treasuryMultisigTransactions.daoId, daoId)
        ))
        .limit(1);
      if (!approval) return res.status(404).json({ success: false, error: 'Approval not found' });
      if (approval.status !== 'submitted' && approval.status !== 'approved') {
        return res.status(409).json({ success: false, error: `Approval is ${approval.status} and cannot be signed` });
      }

      const metadata = asRecord(approval.metadata);
      const onChainProposalId = metadata.onChainProposalId ??
        (typeof metadata.proposalId === 'string' && /^\d+$/.test(metadata.proposalId)
          ? metadata.proposalId
          : undefined);
      if (onChainProposalId === undefined) {
        return res.status(409).json({ success: false, error: 'Approval has no verified on-chain proposal' });
      }

      const [wallet] = await db.select({
        contractAddress: multisigWallets.contractAddress,
        requiredSignatures: multisigWallets.requiredSignatures,
      })
        .from(multisigWallets)
        .where(and(
          eq(multisigWallets.id, approval.multisigWalletId),
          eq(multisigWallets.daoId, daoId),
          eq(multisigWallets.isActive, true)
        ))
        .limit(1);
      if (!wallet) return res.status(409).json({ success: false, error: 'Treasury multisig wallet is not registered' });

      const verified = await treasuryOnchainService.verifyProposalConfirmation(
        wallet.contractAddress,
        transactionHash,
        String(onChainProposalId)
      );
      const userWallets = await db.select({ address: wallets.address })
        .from(wallets)
        .where(and(eq(wallets.userId, userId), eq(wallets.isActive, true)));
      if (!userWallets.some(
        (entry) => entry.address.toLowerCase() === verified.confirmedBy.toLowerCase()
      )) {
        return res.status(403).json({ success: false, error: 'Confirming wallet is not linked to the authenticated user' });
      }

      const proposalState = await treasuryOnchainService.getProposalState(
        wallet.contractAddress,
        String(onChainProposalId)
      );
      if (!matchesProposalRecord(approval, metadata, proposalState, await treasuryOnchainService.getTreasuryDecimals(wallet.contractAddress))) {
        return res.status(409).json({ success: false, error: 'On-chain proposal does not match this record' });
      }
      if (proposalState.status !== 0 && proposalState.status !== 1) {
        return res.status(409).json({ success: false, error: 'On-chain proposal is no longer awaiting confirmations' });
      }
      const runtimeConfig = await treasuryOnchainService.getTreasuryRuntimeConfig(wallet.contractAddress);
      if (runtimeConfig.requiredSignatures !== wallet.requiredSignatures) {
        return res.status(409).json({ success: false, error: 'On-chain and registered signature thresholds differ' });
      }
      const signers = Array.isArray(approval.signers)
        ? approval.signers as Array<Record<string, unknown>>
        : [];
      const updatedSigners = signers.some((signer) =>
        String(signer.address || '').toLowerCase() === verified.confirmedBy.toLowerCase()
      )
        ? signers
        : [...signers, {
            userId,
            address: verified.confirmedBy,
            signedAt: new Date().toISOString(),
            transactionHash: verified.transactionHash,
          }];
      const nextStatus = proposalState.status === 1 ? 'approved' : 'submitted';
      await db.update(treasuryMultisigTransactions)
        .set({
          status: nextStatus,
          currentSignatures: Number(proposalState.confirmations),
          requiredSignatures: Number(proposalState.requiredApprovals),
          signers: updatedSigners,
          approvedAt: nextStatus === 'approved' ? new Date() : approval.approvedAt,
          metadata: {
            ...metadata,
            latestConfirmationTxHash: verified.transactionHash,
            latestConfirmedByAddress: verified.confirmedBy,
          },
          updatedAt: new Date(),
        })
        .where(and(
          eq(treasuryMultisigTransactions.id, approvalId),
          eq(treasuryMultisigTransactions.daoId, daoId),
          inArray(treasuryMultisigTransactions.status, ['submitted', 'approved'])
        ));

      await logConsolidatedAuditEvent({
        dao_id: daoId,
        user_id: userId,
        action: 'multisig_onchain_confirmation_verified',
        severity: 'high',
        details: {
          approvalId,
          signerAddress: verified.confirmedBy,
          transactionHash: verified.transactionHash,
          currentSignatures: Number(proposalState.confirmations),
          requiredSignatures: Number(proposalState.requiredApprovals),
        },
      } as any);
      return res.json({
        success: true,
        approvalId,
        status: nextStatus,
        currentSignatures: Number(proposalState.confirmations),
        requiredSignatures: Number(proposalState.requiredApprovals),
        transactionHash: verified.transactionHash,
      });
    } catch (error: any) {
      console.error('Sign error:', error);
      if (error instanceof AppError) {
        return res.status(error.statusCode).json({ success: false, error: error.message });
      }
      res.status(500).json({ error: 'Failed to sign approval' });
    }
  }
);

/**
 * POST /v1/daos/:daoId/treasury/multisig/:approvalId/execute
 * 
 * Execute an approved multisig proposal.
 * Only after:
 *   1. Threshold signatures collected
 *   2. Timelock expired (if applicable)
 *   3. Caller is authorized signer
 * 
 * Response:
 * {
 *   success: boolean;
 *   transactionHash?: string;       // on-chain tx hash
 *   newBalance?: string;            // treasury balance after execution
 *   status: 'executed';
 * }
 */
router.post(
  '/:approvalId/execute',
  authenticate,
  featureGate('treasury.multisig'),
  daoMembershipGuard,
  advancedModeGuard,
  treasuryMultisigExecuteLimiter,
  async (req: Request, res: Response) => {
    try {
      const { daoId, approvalId } = req.params;
      const userId = (req as any).user?.id;
      const { transactionHash } = req.body as { transactionHash?: string };
      if (!userId) return res.status(401).json({ success: false, error: 'Not authenticated' });
      if (typeof transactionHash !== 'string') {
        return res.status(400).json({ success: false, error: 'On-chain execution transactionHash is required' });
      }

      const [approval] = await db.select()
        .from(treasuryMultisigTransactions)
        .where(and(
          eq(treasuryMultisigTransactions.id, approvalId),
          eq(treasuryMultisigTransactions.daoId, daoId)
        ))
        .limit(1);
      if (!approval) return res.status(404).json({ success: false, error: 'Approval not found' });
      if (
        approval.status !== 'submitted' &&
        approval.status !== 'approved' &&
        approval.status !== 'executed'
      ) {
        return res.status(409).json({ success: false, error: `Approval is ${approval.status} and cannot execute` });
      }
      const metadata = asRecord(approval.metadata);
      const onChainProposalId = metadata.onChainProposalId ??
        (typeof metadata.proposalId === 'string' && /^\d+$/.test(metadata.proposalId)
          ? metadata.proposalId
          : undefined);
      if (onChainProposalId === undefined || !approval.recipient) {
        return res.status(409).json({ success: false, error: 'Approval has no verified on-chain proposal' });
      }

      const [wallet] = await db.select({ contractAddress: multisigWallets.contractAddress })
        .from(multisigWallets)
        .where(and(
          eq(multisigWallets.id, approval.multisigWalletId),
          eq(multisigWallets.daoId, daoId),
          eq(multisigWallets.isActive, true)
        ))
        .limit(1);
      if (!wallet) return res.status(409).json({ success: false, error: 'Treasury multisig wallet is not registered' });
      const proposedBy = metadata.proposedByAddress ?? metadata.proposerAddress;
      if (typeof proposedBy !== 'string') {
        return res.status(409).json({ success: false, error: 'Withdrawal proposal has no verified proposer address' });
      }

      const userWallets = await db.select({ address: wallets.address })
        .from(wallets)
        .where(and(eq(wallets.userId, userId), eq(wallets.isActive, true)));

      if (metadata.proposalKind === 'ADMIN') {
        const expectedAction = metadata.adminAction === 'SET_TIMELOCKS' ? 'SET_TIMELOCKS' : undefined;
        const adminSettlement = await treasuryOnchainService.verifyAdminProposalExecution(
          wallet.contractAddress,
          {
            proposalId: String(onChainProposalId),
            transactionHash,
            expectedAction,
          }
        );
        if (!userWallets.some(
          (entry) => entry.address.toLowerCase() === adminSettlement.executedBy.toLowerCase()
        )) {
          return res.status(403).json({ success: false, error: 'Executing wallet is not linked to the authenticated user' });
        }

        await db.update(treasuryMultisigTransactions)
          .set({
            status: 'executed',
            executedAt: new Date(),
            metadata: {
              ...metadata,
              executionTxHash: adminSettlement.receipt.hash,
              executedByAddress: adminSettlement.executedBy,
              settlementVerified: true,
            },
            updatedAt: new Date(),
          })
          .where(and(
            eq(treasuryMultisigTransactions.id, approvalId),
            eq(treasuryMultisigTransactions.daoId, daoId),
            inArray(treasuryMultisigTransactions.status, ['submitted', 'approved'])
          ));

        if (expectedAction === 'SET_TIMELOCKS') {
          const updatedRuntime = await treasuryOnchainService.getTreasuryRuntimeConfig(wallet.contractAddress);
          if (updatedRuntime.largeTransferDelay !== null) {
            await db.update(daos)
              .set({
                executionDelay: Math.max(1, Math.round(updatedRuntime.largeTransferDelay / 3600)),
                updatedAt: new Date(),
              })
              .where(eq(daos.id, daoId));
          }

          const updatedTimelockConfig = {
            ...asRecord(metadata.timelockConfig),
            smallTransferLimitWei: updatedRuntime.smallTransferLimit,
            smallTransferLimitCusd: updatedRuntime.smallTransferLimit !== null
              ? Number(ethers.formatUnits(updatedRuntime.smallTransferLimit, updatedRuntime.stablecoinDecimals))
              : asRecord(metadata.timelockConfig).smallTransferLimitCusd,
            smallTransferDelaySeconds: updatedRuntime.smallTransferDelay,
            largeTransferDelaySeconds: updatedRuntime.largeTransferDelay,
          };

          await db.update(daoTreasuryDeployments)
            .set({
              postDeployConfig: sql`COALESCE(${daoTreasuryDeployments.postDeployConfig}, '{}'::jsonb) || ${JSON.stringify({
                timelockConfig: updatedTimelockConfig,
              })}::jsonb`,
              updatedAt: new Date(),
            })
            .where(eq(daoTreasuryDeployments.daoId, daoId));
        }

        await logConsolidatedAuditEvent({
          dao_id: daoId,
          user_id: userId,
          action: 'multisig_admin_execution_verified',
          severity: 'critical',
          details: {
            approvalId,
            adminAction: metadata.adminAction,
            executionTxHash: adminSettlement.receipt.hash,
            executedBy: adminSettlement.executedBy,
          },
        } as any);

        return res.json({
          success: true,
          approvalId,
          status: 'executed',
          transactionHash: adminSettlement.receipt.hash,
          executedAt: new Date().toISOString(),
        });
      }

      const settlement = await treasuryOnchainService.verifyProposalExecution(
        wallet.contractAddress,
        {
          proposalId: String(onChainProposalId),
          recipient: approval.recipient,
          amount: approval.amount,
          transactionHash,
          reason: approval.purpose,
          proposedBy,
        }
      );
      if (!userWallets.some(
        (entry) => entry.address.toLowerCase() === settlement.executedBy.toLowerCase()
      )) {
        return res.status(403).json({ success: false, error: 'Executing wallet is not linked to the authenticated user' });
      }

      await treasuryOnchainService.recordBlockchainExecution(
        approvalId,
        transactionHash,
        wallet.contractAddress
      );
      await logConsolidatedAuditEvent({
        dao_id: daoId,
        user_id: userId,
        action: 'multisig_onchain_settlement_verified',
        severity: 'critical',
        details: {
          approvalId,
          executionTxHash: settlement.receipt.hash,
          executedBy: settlement.executedBy,
          stablecoin: settlement.stablecoin,
          netAmount: settlement.netAmount,
        },
      } as any);

      return res.json({
        success: true,
        approvalId,
        status: 'executed',
        transactionHash: settlement.receipt.hash,
        stablecoin: settlement.stablecoin,
        netAmount: settlement.netAmount,
        executedAt: new Date().toISOString(),
      });
    } catch (error: any) {
      console.error('Execute error:', error);
      if (error instanceof AppError) {
        return res.status(error.statusCode).json({ success: false, error: error.message });
      }
      res.status(500).json({ error: 'Failed to execute approval' });
    }
  }
);

/**
 * GET /v1/daos/:daoId/treasury/multisig/signers
 * 
 * List authorized signers for the DAO's multisig.
 * Accessible by all DAO members.
 */
router.get(
  '/signers',
  authenticate,
  featureGate('treasury.multisig'),
  daoMembershipGuard,
  rateLimitPerUser('treasury-multisig-signers-get', 30, '1min'),
  async (req: Request, res: Response) => {
    try {
      const { daoId } = req.params;

      const dao = await db.query.daos.findFirst({ where: eq(daos.id, daoId) });
      if (!dao) return res.status(404).json({ success: false, error: 'DAO not found' });

      if (!dao.chamaTreasuryAddress) {
        return res.json({ success: true, daoId, signers: [] });
      }

      const runtimeConfig = await treasuryOnchainService.getTreasuryRuntimeConfig(dao.chamaTreasuryAddress);
      const [registeredWallet] = await db.select({ id: multisigWallets.id })
        .from(multisigWallets)
        .where(and(
          eq(multisigWallets.daoId, daoId),
          sql`lower(${multisigWallets.contractAddress}) = lower(${dao.chamaTreasuryAddress})`
        ))
        .limit(1);
      const signerRecords = registeredWallet
        ? await db.select().from(multisigSigners).where(and(
            eq(multisigSigners.multisigWalletId, registeredWallet.id),
            eq(multisigSigners.isActive, true)
          ))
        : [];
      const [daoWallets, memberships] = await Promise.all([
        db.select({ userId: wallets.userId, address: wallets.address })
          .from(wallets)
          .where(eq(wallets.isActive, true)),
        db.select({ userId: daoMemberships.userId, role: daoMemberships.role })
          .from(daoMemberships)
          .where(and(
            eq(daoMemberships.daoId, daoId),
            eq(daoMemberships.status, 'approved'),
            eq(daoMemberships.isBanned, false)
          )),
      ]);
      const signers = runtimeConfig.signers.map((address, signerIndex) => {
        const record = signerRecords.find(
          (entry) => entry.signerAddress.toLowerCase() === address.toLowerCase()
        );
        const linkedWallet = daoWallets.find(
          (entry) => entry.address.toLowerCase() === address.toLowerCase()
        );
        const linkedUserId = linkedWallet?.userId ?? record?.userId;
        const membershipRole = memberships.find((entry) => entry.userId === linkedUserId)?.role;
        const role = membershipRole === 'elder'
          ? 'elder'
          : ['admin', 'creator', 'owner', 'founder'].includes(membershipRole || '')
            ? 'admin'
            : linkedWallet
              ? 'member'
              : record?.role === 'lead_signer'
                ? 'lead_signer'
                : 'signer';
        return {
          id: record?.id ?? `${daoId}-${signerIndex}`,
          address,
          role,
          activeSince: record?.joinedAt?.toISOString(),
          isCurrentUserSigner: linkedUserId === (req as any).user?.id,
        };
      });
      res.json({ success: true, daoId, signers });
    } catch (error) {
      console.error('Signers fetch error:', error);
      res.status(500).json({ error: 'Failed to fetch signers' });
    }
  }
);

export default router;
