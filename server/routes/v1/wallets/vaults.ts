/**
 * V1 User Vaults - Personal Vault Management
 * 
 * User vault endpoints (personal finance):
 * - GET    /v1/wallets/vaults
 * - POST   /v1/wallets/vaults (create)
 * - GET    /v1/wallets/vaults/:vaultId
 * - POST   /v1/wallets/vaults/:vaultId/deposit
 * - POST   /v1/wallets/vaults/:vaultId/withdraw ✅ NEW
 * - GET    /v1/wallets/vaults/:vaultId/transactions
 * - PUT    /v1/wallets/vaults/:vaultId (update config)
 * 
 * ⚠️ SECURITY:
 * - Personal vaults are owned by single user (no multisig needed on personal accounts)
 * - Lock constraints still enforced (e.g., savings vault locked until date)
 * - All operations logged to audit trail
 */

import express, { type Request, type Response } from 'express';
import { randomUUID } from 'crypto';
import { ethers } from 'ethers';
import { authenticate } from '../../../auth';
import { rateLimitPerUser } from '../../../middleware/rateLimit';
import { logConsolidatedAuditEvent } from '../../../services/auditConsolidated';
import { and, eq, ne, or } from 'drizzle-orm';
import { db } from '../../../storage';
import { daoMemberships, users, vaults, vaultTransactions, vaultTokenHoldings } from '@shared/schema';
import { TokenRegistry } from '@shared/tokenRegistry';
import { getEventEmitter } from '../../../middleware/websocket-event-emitter';
import { vaultCreationService } from '../../../services/vault/vault-creation';
import {
  DeploymentVerificationError,
  resolveExpectedFactoryAddress,
  verifyOnChainVaultDeployment,
} from '../../../services/vault/vault-deployment-verifier';
import { indexSavingsVaultEvents } from '../../../services/vault/savings-vault-indexer';
import {
  computeSavingsAccounting,
  reconcileSavingsVault,
} from '../../../services/vault/savings-vault-reconciliation';
import {
  indexMaonoVaultEvents,
  reconcileMaonoVault,
} from '../../../services/vault/maono-vault-reconciliation';
import { AppError } from '../../../middleware/errorHandler';

const router = express.Router({ mergeParams: true });

async function findAuthorizedVault(
  vaultId: string,
  userId: string,
  requireDaoAdmin: boolean = false,
): Promise<{ vault: typeof vaults.$inferSelect | null; forbidden?: string }> {
  const [vault] = await db.select().from(vaults).where(eq(vaults.id, vaultId)).limit(1);
  if (!vault) return { vault: null };

  const isDaoVault = vault.ownerType === 'dao' && Boolean(vault.daoId);
  if (isDaoVault) {
    const [membership] = await db
      .select({
        role: daoMemberships.role,
        status: daoMemberships.status,
        isBanned: daoMemberships.isBanned,
        isAdmin: daoMemberships.isAdmin,
        isElder: daoMemberships.isElder,
      })
      .from(daoMemberships)
      .where(and(eq(daoMemberships.daoId, vault.daoId!), eq(daoMemberships.userId, userId)))
      .limit(1);

    if (!membership || membership.status !== 'approved' || membership.isBanned) {
      return { vault: null, forbidden: 'Approved DAO membership required' };
    }
    if (requireDaoAdmin) {
      const role = (membership.role || '').toLowerCase();
      if (!['admin', 'elder'].includes(role) && membership.isAdmin !== true && membership.isElder !== true) {
        return { vault: null, forbidden: 'Only approved DAO administrators and elders can perform this action' };
      }
    }
    return { vault };
  }

  if (vault.userId !== userId && vault.ownerId !== userId) {
    return { vault: null };
  }
  return { vault };
}

// ════════════════════════════════════════════════════════════════════════════════
// GET ALL PERSONAL VAULTS
// ════════════════════════════════════════════════════════════════════════════════
router.get(
  '/',
  authenticate,
  async (req: Request, res: Response) => {
    try {
      const userId = (req as any).user?.id;
      const userVaults = await db
        .select()
        .from(vaults)
        .where(or(eq(vaults.userId, userId), eq(vaults.ownerId, userId)));

      res.json({
        success: true,
        data: userVaults,
        vaults: userVaults,
      });
    } catch (error) {
      console.error('Failed to get personal vaults:', error);
      res.status(500).json({ error: 'Failed to fetch personal vaults' });
    }
  }
);

// ════════════════════════════════════════════════════════════════════════════════
// GET VAULT SUMMARY STATS (must be registered before /:vaultId)
// ════════════════════════════════════════════════════════════════════════════════
router.get(
  '/stats',
  authenticate,
  async (req: Request, res: Response) => {
    try {
      const userId = (req as any).user?.id;
      const userVaults = await db
        .select()
        .from(vaults)
        .where(or(eq(vaults.userId, userId), eq(vaults.ownerId, userId)));

      const activeVaults = userVaults.filter((v) => v.isActive !== false).length;
      const totalValue = userVaults.reduce(
        (sum, v) => sum + parseFloat(v.totalValueLocked || v.balance || '0'),
        0
      );
      const totalYield = userVaults.reduce(
        (sum, v) => sum + parseFloat(v.yieldGenerated || '0'),
        0
      );
      const weightedApy =
        totalValue > 0
          ? userVaults.reduce(
              (sum, v) =>
                sum +
                parseFloat(v.totalValueLocked || v.balance || '0') *
                  (parseFloat(v.interestRate || '0') * 100),
              0
            ) / totalValue
          : 0;

      res.json({
        success: true,
        totalValue: totalValue.toFixed(2),
        activeVaults,
        totalYield: totalYield.toFixed(2),
        averageAPY: weightedApy.toFixed(2),
      });
    } catch (error) {
      console.error('Failed to get vault stats:', error);
      res.status(500).json({ error: 'Failed to fetch vault stats' });
    }
  }
);

// ════════════════════════════════════════════════════════════════════════════════
// GET SUPPORTED SAVINGS VAULT NETWORKS & ASSETS (must be before /:vaultId)
// ════════════════════════════════════════════════════════════════════════════════
const SUPPORTED_SAVINGS_CHAINS = [
  { chainId: 42220, name: 'Celo Mainnet', networkType: 'mainnet' as const },
  { chainId: 44787, name: 'Celo Alfajores', networkType: 'testnet' as const },
  { chainId: 8453, name: 'Base Mainnet', networkType: 'mainnet' as const },
  { chainId: 137, name: 'Polygon Mainnet', networkType: 'mainnet' as const },
  { chainId: 31337, name: 'Local Hardhat EVM', networkType: 'testnet' as const },
];

const MAX_LOCK_SECONDS = 10 * 365 * 24 * 60 * 60;

router.get(
  '/config',
  authenticate,
  async (_req: Request, res: Response) => {
    try {
      const networks = SUPPORTED_SAVINGS_CHAINS.map((chain) => {
        const savingsFactoryAddress = resolveExpectedFactoryAddress('savings', chain.chainId);
        const yieldFactoryAddress = resolveExpectedFactoryAddress('yield', chain.chainId);
        const assets = TokenRegistry.getActiveTokens()
          .map((t) => {
            const addr = TokenRegistry.getTokenAddress(t.symbol, chain.networkType);
            return addr
              ? { symbol: t.symbol, name: t.name, address: addr, decimals: t.decimals }
              : null;
          })
          .filter(Boolean);

        return {
          chainId: chain.chainId,
          name: chain.name,
          networkType: chain.networkType,
          savingsFactoryAddress,
          yieldFactoryAddress,
          isSavingsSupported: Boolean(savingsFactoryAddress) && assets.length > 0,
          assets,
        };
      });

      return res.json({
        success: true,
        maxLockSeconds: MAX_LOCK_SECONDS,
        networks,
      });
    } catch (error) {
      console.error('Failed to get vault config:', error);
      return res.status(500).json({ error: 'Failed to load vault configuration' });
    }
  }
);

// ════════════════════════════════════════════════════════════════════════════════
// GET SINGLE PERSONAL VAULT (must be registered after /stats and /config)
// ════════════════════════════════════════════════════════════════════════════════
router.get(
  '/:vaultId',
  authenticate,
  async (req: Request, res: Response) => {
    try {
      const { vaultId } = req.params;
      const userId = (req as any).user?.id;

      const { vault, forbidden } = await findAuthorizedVault(vaultId, userId, false);
      if (forbidden) return res.status(403).json({ error: forbidden });
      if (!vault) {
        return res.status(404).json({ error: 'Vault not found' });
      }

      return res.json({ success: true, vault });
    } catch (error) {
      console.error('Failed to fetch vault:', error);
      return res.status(500).json({ error: 'Failed to fetch vault' });
    }
  }
);

// ════════════════════════════════════════════════════════════════════════════════
// CREATE PERSONAL VAULT
// ════════════════════════════════════════════════════════════════════════════════
router.post(
  '/',
  authenticate,
  rateLimitPerUser('wallet-vaults-create', 5, '1h'),
  async (req: Request, res: Response) => {
    try {
      const userId = (req as any).user?.id;
      const { name, description, vaultType, primaryCurrency, daoId, ...config } = req.body;

      if (daoId) {
        if (typeof daoId !== 'string' || typeof name !== 'string' || !name.trim()) {
          return res.status(400).json({ error: 'DAO ID and vault name are required' });
        }
        const [membership] = await db.select({
          role: daoMemberships.role,
          status: daoMemberships.status,
          isBanned: daoMemberships.isBanned,
          isAdmin: daoMemberships.isAdmin,
          isElder: daoMemberships.isElder,
        })
          .from(daoMemberships)
          .where(and(
            eq(daoMemberships.daoId, daoId),
            eq(daoMemberships.userId, userId),
          ))
          .limit(1);
        if (!membership || membership.status !== 'approved' || membership.isBanned) {
          return res.status(403).json({ error: 'Approved DAO membership is required to create a DAO vault' });
        }
        if (
          !['admin', 'elder'].includes((membership.role || '').toLowerCase()) &&
          membership.isAdmin !== true &&
          membership.isElder !== true
        ) {
          return res.status(403).json({ error: 'Only DAO administrators and elders can create DAO vaults' });
        }

        const riskLevel = config.riskLevel || config.riskProfile || 'medium';
        if (!['low', 'medium', 'high'].includes(riskLevel)) {
          return res.status(400).json({ error: 'Risk level must be low, medium, or high' });
        }

        const allocationInputs = config.isMultiAsset && Array.isArray(config.allocations)
          ? config.allocations as unknown[]
          : [];
        if (allocationInputs.some((allocation) => {
          const symbol = (allocation as { symbol?: unknown } | null)?.symbol;
          return typeof symbol !== 'string' || !symbol.trim();
        })) {
          return res.status(400).json({
            error: 'Each multi-asset allocation must include a token symbol',
          });
        }
        const allocations = allocationInputs.length
          ? allocationInputs.map((allocation) => ({
              symbol: ((allocation as { symbol: string }).symbol).trim(),
            }))
          : undefined;
        const vault = await vaultCreationService.createDaoVault({
          daoId,
          creatorId: userId,
          name: name || 'DAO Treasury Vault',
          description,
          currency: primaryCurrency || 'cUSD',
          vaultType: vaultType || 'regular',
          riskLevel: riskLevel as 'low' | 'medium' | 'high',
          vaultConfig: config,
          allocations,
        });

        await logConsolidatedAuditEvent({
          user_id: userId,
          dao_id: daoId,
          action: 'vault_created',
          severity: 'high',
          details: {
            vaultId: vault.id,
            name: vault.name,
            vaultType: vault.vaultType,
            isDaoVault: true,
          },
        } as any);

        return res.status(201).json({
          success: true,
          vaultId: vault.id,
          message: 'DAO vault created successfully',
        });
      }

      // Ensure limit for personal vaults (Free Tier = 3 maximum)
      const existingPersonalVaults = await db
        .select()
        .from(vaults)
        .where(eq(vaults.ownerId, userId));

      // Let's assume standard tier logic here, currently capping at 3
      if (existingPersonalVaults.length >= 3) {
        return res.status(400).json({
          error: 'Vault limit reached',
          reason: 'You can only create up to 3 personal vaults on the Free tier.',
        });
      }

      const vaultId = randomUUID();
      const effectiveType = vaultType || 'regular';
      const requiresOnChain = ['savings', 'locked_savings', 'yield'].includes(effectiveType);

      const selectedChainId =
        typeof config.chainId === 'number' && Number.isInteger(config.chainId)
          ? config.chainId
          : 42220;
      const chainMeta = SUPPORTED_SAVINGS_CHAINS.find((c) => c.chainId === selectedChainId);
      const selectedCurrency = primaryCurrency || 'cUSD';
      const tokenInfo = TokenRegistry.getToken(selectedCurrency);

      if (requiresOnChain) {
        if (!chainMeta) {
          return res.status(400).json({ error: `Unsupported network chainId: ${selectedChainId}` });
        }
        const assetAddr = tokenInfo
          ? TokenRegistry.getTokenAddress(selectedCurrency, chainMeta.networkType)
          : null;
        if (!tokenInfo || !assetAddr) {
          return res.status(400).json({
            error: `Asset ${selectedCurrency} is not supported on ${chainMeta.name}`,
          });
        }
      }

      const policyInput = String(
        config.withdrawalPolicy || (effectiveType === 'locked_savings' ? 'vault_maturity' : 'flexible'),
      ).toLowerCase();
      if (!['flexible', 'vault_maturity', 'deposit_maturity'].includes(policyInput)) {
        return res.status(400).json({ error: `Invalid withdrawalPolicy: ${policyInput}` });
      }
      if (effectiveType === 'locked_savings' && policyInput === 'flexible') {
        return res.status(400).json({
          error: 'Locked savings vaults require vault_maturity or deposit_maturity policy',
        });
      }

      const nowSec = Math.floor(Date.now() / 1000);
      let vaultMaturityAtSec = 0;
      let defaultLockDurationSec = 0;
      let lockedUntilDate: Date | null = null;

      if (policyInput === 'vault_maturity') {
        const rawMaturity = config.vaultMaturityAt
          ? Number(config.vaultMaturityAt)
          : config.maturityDate
          ? Math.floor(new Date(config.maturityDate).getTime() / 1000)
          : config.lockDays
          ? nowSec + Number(config.lockDays) * 86400
          : 0;
        if (
          !Number.isFinite(rawMaturity) ||
          rawMaturity <= nowSec ||
          rawMaturity > nowSec + MAX_LOCK_SECONDS
        ) {
          return res.status(400).json({
            error: 'vault_maturity requires a future unlock timestamp within 10 years',
          });
        }
        vaultMaturityAtSec = Math.floor(rawMaturity);
        lockedUntilDate = new Date(vaultMaturityAtSec * 1000);
      } else if (policyInput === 'deposit_maturity') {
        const rawLockSec = config.defaultLockDuration
          ? Number(config.defaultLockDuration)
          : config.depositLockDays
          ? Number(config.depositLockDays) * 86400
          : 0;
        if (
          !Number.isFinite(rawLockSec) ||
          rawLockSec <= 0 ||
          rawLockSec > MAX_LOCK_SECONDS
        ) {
          return res.status(400).json({
            error: 'deposit_maturity requires a positive lock duration within 10 years',
          });
        }
        defaultLockDurationSec = Math.floor(rawLockSec);
      }

      const cadence = String(config.cadence || 'unrestricted').toLowerCase();
      if (!['unrestricted', 'one_time', 'weekly', 'monthly', 'quarterly', 'custom'].includes(cadence)) {
        return res.status(400).json({ error: `Invalid contribution cadence: ${cadence}` });
      }
      const customIntervalSeconds =
        cadence === 'custom' ? Math.floor(Number(config.customIntervalSeconds || 0)) : 0;
      if (cadence === 'custom' && (!Number.isFinite(customIntervalSeconds) || customIntervalSeconds <= 0)) {
        return res.status(400).json({ error: 'Custom schedule requires customIntervalSeconds > 0' });
      }

      const deploymentRef = requiresOnChain
        ? ethers.keccak256(ethers.toUtf8Bytes(vaultId))
        : undefined;
      const expectedFactoryAddress = requiresOnChain
        ? resolveExpectedFactoryAddress(effectiveType, selectedChainId)
        : null;
      const expectedAssetAddress =
        chainMeta && tokenInfo
          ? TokenRegistry.getTokenAddress(selectedCurrency, chainMeta.networkType)
          : null;

      await db.insert(vaults).values({
        id: vaultId as any,
        name: name || 'Personal Vault',
        description: description || null,
        vaultType: effectiveType,
        currency: selectedCurrency,
        address: null,
        ownerId: userId,
        ownerType: 'user',
        userId,
        creatorId: userId,
        balance: '0',
        lockedUntil: lockedUntilDate,
        status: requiresOnChain ? 'DEPLOYMENT_PENDING' : 'ACTIVE',
        isActive: !requiresOnChain,
        vaultConfig: {
          ...config,
          chainId: selectedChainId,
          withdrawalPolicy: policyInput,
          vaultMaturityAt: vaultMaturityAtSec,
          defaultLockDuration: defaultLockDurationSec,
          allowDepositsAfterLock: config.allowDepositsAfterLock !== false,
          schedule: {
            cadence,
            targetAmount: config.targetAmount ? String(config.targetAmount) : null,
            customIntervalSeconds,
            automationMode: 'manual',
            status: cadence === 'unrestricted' ? 'none' : 'active',
            updatedAt: new Date().toISOString(),
          },
          requiresOnChainDeployment: requiresOnChain,
          expectedFactoryType:
            effectiveType === 'yield'
              ? 'MaonoVaultFactory'
              : requiresOnChain
              ? 'SavingsVaultFactory'
              : null,
          ...(expectedFactoryAddress ? { factoryAddress: expectedFactoryAddress } : {}),
          ...(expectedAssetAddress ? { assetAddress: expectedAssetAddress } : {}),
          ...(deploymentRef ? { deploymentRef } : {}),
          deploymentStatus: requiresOnChain ? 'deployment_pending' : 'configured',
          deploymentVerified: false,
        },
        createdAt: new Date(),
        updatedAt: new Date()
      } as any);

      // Initialize token holdings if multi-asset allocations are provided
      if (config.isMultiAsset && Array.isArray(config.allocations)) {
        const holdingsToInsert = config.allocations.map((alloc: any) => ({
          vaultId: vaultId,
          tokenSymbol: alloc.symbol,
          balance: '0',
          valueUSD: '0',
        }));
        
        if (holdingsToInsert.length > 0) {
          await db.insert(vaultTokenHoldings).values(holdingsToInsert);
        }
      }

      // Log creation
      await logConsolidatedAuditEvent({
        user_id: userId,
        action: 'vault_created',
        severity: 'low',
        details: {
          vaultId,
          name,
          vaultType,
          isDaoVault: !!daoId
        },
      } as any);

      res.status(201).json({
        success: true,
        vaultId,
        status: requiresOnChain ? 'DEPLOYMENT_PENDING' : 'ACTIVE',
        deploymentParams: requiresOnChain
          ? effectiveType === 'yield'
            ? {
                factoryType: 'MaonoVaultFactory',
                chainId: selectedChainId,
                factoryAddress: expectedFactoryAddress,
                assetAddress: expectedAssetAddress,
                name: name || 'Yield Vault',
                symbol: `mv${selectedCurrency}`,
                vaultTypeIndex: 3, // MaonoVault.VaultType.INVESTING
              }
            : {
                factoryType: 'SavingsVaultFactory',
                deploymentRef,
                chainId: selectedChainId,
                factoryAddress: expectedFactoryAddress,
                assetAddress: expectedAssetAddress,
                withdrawalPolicy: policyInput,
                vaultMaturityAt: vaultMaturityAtSec,
                defaultLockDuration: defaultLockDurationSec,
                allowDepositsAfterLock: config.allowDepositsAfterLock !== false,
                cadence,
                targetContributionAmount: config.targetAmount ? String(config.targetAmount) : '0',
                customIntervalSeconds,
              }
          : null,
        message: 'Vault created successfully',
      });
    } catch (error) {
      console.error('Vault creation error:', error);
      if (error instanceof AppError) {
        return res.status(error.statusCode).json({ error: error.message, code: error.code });
      }
      res.status(500).json({ error: 'Failed to create vault' });
    }
  }
);

// ════════════════════════════════════════════════════════════════════════════════
// USER VAULT WITHDRAWAL
// ════════════════════════════════════════════════════════════════════════════════

/**
 * POST /v1/wallets/vaults/:vaultId/withdraw
 * Withdraw funds from personal vault
 * 
 * ✅ REAL DATABASE IMPLEMENTATION
 * - Checks vault ownership (user must be vault owner)
 * - Validates vault constraints (lock status, amount limits)
 * - For savings vault: checks if lock duration expired
 * - For escrow vault: checks if conditions are met
 * - Updates vault balance and creates transaction record
 * - No multisig required for personal accounts (user is sole owner)
 * 
 * ⚠️ CONSTRAINTS:
 * - Savings vaults: Cannot withdraw before lock expires
 * - Escrow vaults: Cannot withdraw before conditions met
 * - Personal vaults: Withdrawal amount ≤ available balance
 */
// ════════════════════════════════════════════════════════════════════════════════
// CONFIRM ON-CHAIN VAULT DEPLOYMENT (SavingsVaultFactory / MaonoVaultFactory)
// ════════════════════════════════════════════════════════════════════════════════
router.patch(
  '/:vaultId/schedule',
  authenticate,
  rateLimitPerUser('wallet-vaults-schedule', 20, '10min'),
  async (req: Request, res: Response) => {
    try {
      const { vaultId } = req.params;
      const userId = (req as any).user?.id;
      const { cadence, targetAmount, customIntervalSeconds, status } = req.body || {};

      const [vault] = await db
        .select()
        .from(vaults)
        .where(and(eq(vaults.id, vaultId), or(eq(vaults.userId, userId), eq(vaults.ownerId, userId))))
        .limit(1);

      if (!vault) {
        return res.status(404).json({ error: 'Vault not found' });
      }

      const nextCadence = String(cadence || 'unrestricted').toLowerCase();
      if (!['unrestricted', 'one_time', 'weekly', 'monthly', 'quarterly', 'custom'].includes(nextCadence)) {
        return res.status(400).json({ error: `Invalid contribution cadence: ${nextCadence}` });
      }
      const nextCustomSec =
        nextCadence === 'custom' ? Math.floor(Number(customIntervalSeconds || 0)) : 0;
      if (nextCadence === 'custom' && (!Number.isFinite(nextCustomSec) || nextCustomSec <= 0)) {
        return res.status(400).json({ error: 'Custom schedule requires customIntervalSeconds > 0' });
      }
      const nextStatus =
        status && ['active', 'paused', 'cancelled'].includes(String(status))
          ? String(status)
          : nextCadence === 'unrestricted'
          ? 'cancelled'
          : 'active';

      const prevConfig = (vault.vaultConfig && typeof vault.vaultConfig === 'object'
        ? vault.vaultConfig
        : {}) as Record<string, unknown>;

      const nextSchedule = {
        cadence: nextCadence,
        targetAmount: targetAmount ? String(targetAmount) : null,
        customIntervalSeconds: nextCustomSec,
        automationMode: 'manual', // Never auto-debits external wallets
        status: nextStatus,
        updatedAt: new Date().toISOString(),
      };

      const [updated] = await db
        .update(vaults)
        .set({
          vaultConfig: {
            ...prevConfig,
            cadence: nextCadence,
            schedule: nextSchedule,
          },
          updatedAt: new Date(),
        })
        .where(eq(vaults.id, vaultId))
        .returning();

      return res.json({ success: true, schedule: nextSchedule, vault: updated });
    } catch (error) {
      console.error('Failed to update vault schedule:', error);
      return res.status(500).json({ error: 'Failed to update contribution schedule' });
    }
  }
);

router.post(
  '/:vaultId/confirm-deployment',
  authenticate,
  rateLimitPerUser('wallet-vaults-confirm-deploy', 10, '10min'),
  async (req: Request, res: Response) => {
    try {
      const { vaultId } = req.params;
      const userId = (req as any).user?.id;
      const { contractAddress, deploymentTxHash, factoryAddress, deploymentRef, chainId } = req.body || {};

      if (typeof contractAddress !== 'string' || !/^0x[a-fA-F0-9]{40}$/.test(contractAddress)) {
        return res.status(400).json({ error: 'Valid contractAddress (0x...) is required' });
      }
      if (typeof deploymentTxHash !== 'string' || !/^0x[a-fA-F0-9]{64}$/.test(deploymentTxHash)) {
        return res.status(400).json({ error: 'Valid deploymentTxHash (0x...) is required' });
      }

      const [vault] = await db
        .select()
        .from(vaults)
        .where(eq(vaults.id, vaultId))
        .limit(1);

      if (!vault) {
        return res.status(404).json({ error: 'Vault not found' });
      }

      const isDaoVault = vault.ownerType === 'dao' && Boolean(vault.daoId);
      if (isDaoVault) {
        const [membership] = await db
          .select({
            role: daoMemberships.role,
            status: daoMemberships.status,
            isBanned: daoMemberships.isBanned,
            isAdmin: daoMemberships.isAdmin,
            isElder: daoMemberships.isElder,
          })
          .from(daoMemberships)
          .where(and(eq(daoMemberships.daoId, vault.daoId!), eq(daoMemberships.userId, userId)))
          .limit(1);
        if (
          !membership ||
          membership.status !== 'approved' ||
          membership.isBanned ||
          (!['admin', 'elder'].includes((membership.role || '').toLowerCase()) &&
            membership.isAdmin !== true &&
            membership.isElder !== true)
        ) {
          return res.status(403).json({ error: 'Only approved DAO administrators and elders can confirm DAO vault deployment' });
        }
      } else if (vault.userId !== userId && vault.ownerId !== userId) {
        return res.status(404).json({ error: 'Vault not found' });
      }

      const prevConfig = (vault.vaultConfig && typeof vault.vaultConfig === 'object' ? vault.vaultConfig : {}) as Record<string, unknown>;

      // Idempotency: only if already verified & bound to the same address and tx hash
      if (
        vault.address &&
        vault.address.toLowerCase() === contractAddress.toLowerCase() &&
        prevConfig.deploymentVerified === true &&
        String(prevConfig.deploymentTxHash || '').toLowerCase() === deploymentTxHash.toLowerCase()
      ) {
        return res.json({ success: true, vault, alreadyConfirmed: true });
      }
      if (vault.address && vault.address.toLowerCase() !== contractAddress.toLowerCase()) {
        return res.status(409).json({ error: 'Vault is already bound to a different contract address' });
      }

      // Prevent reuse of an already-bound contract address across vaults
      const [existingAddr] = await db
        .select({ id: vaults.id })
        .from(vaults)
        .where(and(ne(vaults.id, vaultId), eq(vaults.address, contractAddress)))
        .limit(1);
      if (existingAddr) {
        return res.status(409).json({ error: 'Contract address is already bound to another vault' });
      }

      const [ownerUser] = await db
        .select({ walletAddress: users.walletAddress })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);

      const expectedOwnerWallet = isDaoVault
        ? String(prevConfig.vaultOwnerAddress || '')
        : ownerUser?.walletAddress || (req as any).user?.walletAddress || '';

      const effectiveChainId =
        typeof chainId === 'number'
          ? chainId
          : typeof prevConfig.chainId === 'number'
          ? prevConfig.chainId
          : 42220;

      const networkType = effectiveChainId === 44787 || effectiveChainId === 31337 ? 'testnet' : 'mainnet';
      const expectedAssetAddress = vault.currency
        ? TokenRegistry.getTokenAddress(vault.currency, networkType) || undefined
        : undefined;

      const verified = await verifyOnChainVaultDeployment({
        vaultId,
        vaultType: vault.vaultType || 'savings',
        contractAddress,
        deploymentTxHash,
        expectedOwnerWallet,
        ownershipType: isDaoVault ? 'DAO' : 'PERSONAL',
        expectedBeneficiaryDaoId: isDaoVault ? vault.daoId || undefined : undefined,
        expectedBeneficiaryTreasury: isDaoVault
          ? String(prevConfig.beneficiaryTreasuryAddress || '') || undefined
          : undefined,
        expectedChainId: effectiveChainId,
        expectedFactoryAddress:
          typeof factoryAddress === 'string'
            ? factoryAddress
            : typeof prevConfig.factoryAddress === 'string'
            ? prevConfig.factoryAddress
            : undefined,
        expectedAssetAddress,
        expectedDeploymentRef:
          typeof deploymentRef === 'string'
            ? deploymentRef
            : typeof prevConfig.deploymentRef === 'string'
            ? prevConfig.deploymentRef
            : undefined,
        expectedLockedUntil: vault.lockedUntil,
      });

      const [updated] = await db
        .update(vaults)
        .set({
          address: verified.contractAddress,
          status: 'ACTIVE',
          isActive: true,
          vaultConfig: {
            ...prevConfig,
            deploymentStatus: 'deployed',
            deploymentVerified: true,
            deploymentTxHash: verified.deploymentTxHash,
            factoryAddress: verified.factoryAddress,
            chainId: verified.chainId,
            onChainOwner: verified.onChainOwner,
            onChainAsset: verified.onChainAsset,
            ...(verified.deploymentRef ? { deploymentRef: verified.deploymentRef } : {}),
            ...(verified.withdrawalPolicy !== undefined
              ? { onChainWithdrawalPolicy: verified.withdrawalPolicy }
              : {}),
            ...(verified.vaultMaturityAt !== undefined
              ? { onChainMaturityAt: verified.vaultMaturityAt }
              : {}),
            verifiedBlockNumber: verified.blockNumber,
            verifiedAt: new Date().toISOString(),
          },
          updatedAt: new Date(),
        })
        .where(eq(vaults.id, vaultId))
        .returning();

      return res.json({ success: true, vault: updated, verification: verified });
    } catch (error) {
      if (error instanceof DeploymentVerificationError) {
        return res.status(error.statusCode).json({ error: error.message, code: error.code });
      }
      console.error('Failed to confirm vault deployment:', error);
      return res.status(500).json({ error: 'Failed to confirm vault deployment' });
    }
  }
);

router.post(
  '/:vaultId/fail-deployment',
  authenticate,
  rateLimitPerUser('wallet-vaults-fail-deploy', 10, '10min'),
  async (req: Request, res: Response) => {
    try {
      const { vaultId } = req.params;
      const userId = (req as any).user?.id;
      const { reason, retry } = req.body || {};

      const { vault, forbidden } = await findAuthorizedVault(vaultId, userId, true);
      if (forbidden) return res.status(403).json({ error: forbidden });

      if (!vault) {
        return res.status(404).json({ error: 'Vault not found' });
      }
      if (vault.address) {
        return res.status(409).json({ error: 'Cannot mark an already-deployed vault as failed' });
      }

      const prevConfig = (vault.vaultConfig && typeof vault.vaultConfig === 'object' ? vault.vaultConfig : {}) as Record<string, unknown>;
      const nextStatus = retry ? 'DEPLOYMENT_PENDING' : 'DEPLOYMENT_FAILED';
      const [updated] = await db
        .update(vaults)
        .set({
          status: nextStatus,
          isActive: false,
          vaultConfig: {
            ...prevConfig,
            deploymentStatus: retry ? 'deployment_pending' : 'deployment_failed',
            deploymentVerified: false,
            lastDeploymentError: typeof reason === 'string' ? reason : 'Deployment failed or rejected',
            failedAt: new Date().toISOString(),
          },
          updatedAt: new Date(),
        })
        .where(eq(vaults.id, vaultId))
        .returning();

      return res.json({ success: true, vault: updated });
    } catch (error) {
      console.error('Failed to update failed vault deployment:', error);
      return res.status(500).json({ error: 'Failed to update deployment status' });
    }
  }
);

router.get(
  '/:vaultId/accounting',
  authenticate,
  async (req: Request, res: Response) => {
    try {
      const { vaultId } = req.params;
      const userId = (req as any).user?.id;

      const [vault] = await db
        .select()
        .from(vaults)
        .where(eq(vaults.id, vaultId))
        .limit(1);

      if (!vault) {
        return res.status(404).json({ error: 'Vault not found' });
      }

      const isDaoVault = vault.ownerType === 'dao' && Boolean(vault.daoId);
      if (isDaoVault) {
        const [membership] = await db
          .select({ status: daoMemberships.status, isBanned: daoMemberships.isBanned })
          .from(daoMemberships)
          .where(and(eq(daoMemberships.daoId, vault.daoId!), eq(daoMemberships.userId, userId)))
          .limit(1);
        if (!membership || membership.status !== 'approved' || membership.isBanned) {
          return res.status(403).json({ error: 'DAO membership required to view DAO vault accounting' });
        }
      } else if (vault.userId !== userId && vault.ownerId !== userId) {
        return res.status(404).json({ error: 'Vault not found' });
      }

      const cfg = (vault.vaultConfig && typeof vault.vaultConfig === 'object'
        ? vault.vaultConfig
        : {}) as Record<string, unknown>;
      const chainId = typeof cfg.chainId === 'number' ? cfg.chainId : 42220;
      const tokenInfo = vault.currency ? TokenRegistry.getToken(vault.currency) : null;
      const decimals = tokenInfo?.decimals ?? 18;
      const networkType = chainId === 44787 || chainId === 31337 ? 'testnet' : 'mainnet';
      const expectedAssetAddress = vault.currency
        ? TokenRegistry.getTokenAddress(vault.currency, networkType) || undefined
        : undefined;

      const isYieldVault = vault.vaultType === 'yield';
      if (isYieldVault) {
        const [ownerUser] = await db
          .select({ walletAddress: users.walletAddress })
          .from(users)
          .where(eq(users.id, userId))
          .limit(1);

        const report = await reconcileMaonoVault({
          vaultId: vault.id,
          contractAddress: vault.address || null,
          chainId,
          currency: vault.currency || 'cUSD',
          assetDecimals: decimals,
          ownerWalletAddress: isDaoVault
            ? (typeof cfg.vaultOwnerAddress === 'string' ? cfg.vaultOwnerAddress : null)
            : ownerUser?.walletAddress || (req as any).user?.walletAddress || null,
          databaseBalance: vault.balance,
        });

        return res.json({
          success: true,
          vaultCategory: 'yield_erc4626',
          ownershipType: isDaoVault ? 'DAO' : 'PERSONAL',
          beneficiaryDaoId: isDaoVault ? vault.daoId : null,
          beneficiaryTreasuryAddress: isDaoVault ? (cfg.beneficiaryTreasuryAddress ?? null) : null,
          freshnessState: report.freshnessState,
          lastVerifiedBlock: report.lastVerifiedBlock,
          lastVerifiedAt: report.lastVerifiedAt,
          discrepancies: report.discrepancies,
          yieldAccounting: report.accounting,
          accounting: {
            ...report.accounting,
            activePrincipal: report.accounting.userPositionNav ?? report.accounting.currentNav,
            withdrawableAmount: report.accounting.redeemableAssets,
          },
        });
      }

      const isIdleSavings = ['savings', 'locked_savings'].includes(vault.vaultType || '');
      if (isIdleSavings && vault.address) {
        if (vault.vaultType === 'yield') {
        const [ownerUser] = await db
          .select({ walletAddress: users.walletAddress })
          .from(users)
          .where(eq(users.id, userId))
          .limit(1);

        const report = await reconcileMaonoVault({
          vaultId: vault.id,
          contractAddress: vault.address || null,
          chainId,
          currency: vault.currency || 'cUSD',
          assetDecimals: tokenInfo?.decimals ?? 18,
          ownerWalletAddress: ownerUser?.walletAddress || (req as any).user?.walletAddress || null,
          databaseBalance: vault.balance,
        });

        return res.json({ success: true, reconciliation: report });
      }

      const report = await reconcileSavingsVault({
          vaultId: vault.id,
          contractAddress: vault.address,
          chainId,
          currency: vault.currency || 'cUSD',
          decimals,
          expectedAssetAddress,
          databaseBalance: vault.balance,
        });

        return res.json({
          success: true,
          freshnessState: report.freshnessState,
          lastVerifiedBlock: report.lastVerifiedBlock,
          lastVerifiedAt: report.lastVerifiedAt,
          discrepancies: report.discrepancies,
          accounting: {
            ...report.accounting,
            // Back-compat aliases alongside canonical fields
            principalDeposited: report.accounting.totalPrincipalDeposited,
            principalWithdrawn: report.accounting.totalPrincipalWithdrawn,
            withdrawableAmount: report.accounting.withdrawablePrincipal,
            lockedAmount: report.accounting.lockedPrincipal,
            pendingWithdrawal: report.accounting.pendingWithdrawals,
            failedWithdrawal: report.accounting.failedWithdrawals,
          },
        });
      }

      const txs = await db
        .select()
        .from(vaultTransactions)
        .where(eq(vaultTransactions.vaultId, vaultId));

      const isLocked =
        Boolean(vault.lockedUntil && new Date(vault.lockedUntil).getTime() > Date.now()) ||
        vault.status === 'PAUSED' ||
        vault.status === 'DEPLOYMENT_PENDING' ||
        vault.status === 'DEPLOYMENT_FAILED';

      const canonical = computeSavingsAccounting({
        vaultId: vault.id,
        currency: vault.currency || 'cUSD',
        decimals,
        txs,
        isPaused: isLocked,
      });

      const realizedYield = isIdleSavings ? '0' : (vault.yieldGenerated || '0');

      return res.json({
        success: true,
        freshnessState: isIdleSavings ? 'unavailable' : 'verified',
        lastVerifiedBlock: null,
        lastVerifiedAt: null,
        discrepancies: [],
        accounting: {
          ...canonical,
          realizedYield,
          principalDeposited: canonical.totalPrincipalDeposited,
          principalWithdrawn: canonical.totalPrincipalWithdrawn,
          withdrawableAmount: canonical.withdrawablePrincipal,
          lockedAmount: canonical.lockedPrincipal,
          pendingWithdrawal: canonical.pendingWithdrawals,
          failedWithdrawal: canonical.failedWithdrawals,
        },
      });
    } catch (error) {
      console.error('Failed to get vault accounting:', error);
      return res.status(500).json({ error: 'Failed to fetch vault accounting' });
    }
  }
);

router.get(
  '/:vaultId/reconciliation',
  authenticate,
  async (req: Request, res: Response) => {
    try {
      const { vaultId } = req.params;
      const userId = (req as any).user?.id;

      const [vault] = await db
        .select()
        .from(vaults)
        .where(and(eq(vaults.id, vaultId), or(eq(vaults.userId, userId), eq(vaults.ownerId, userId))))
        .limit(1);

      if (!vault) {
        return res.status(404).json({ error: 'Vault not found' });
      }

      const cfg = (vault.vaultConfig && typeof vault.vaultConfig === 'object'
        ? vault.vaultConfig
        : {}) as Record<string, unknown>;
      const chainId = typeof cfg.chainId === 'number' ? cfg.chainId : 42220;
      const tokenInfo = vault.currency ? TokenRegistry.getToken(vault.currency) : null;
      const networkType = chainId === 44787 || chainId === 31337 ? 'testnet' : 'mainnet';
      const expectedAssetAddress = vault.currency
        ? TokenRegistry.getTokenAddress(vault.currency, networkType) || undefined
        : undefined;

      if (vault.vaultType === 'yield') {
        const [ownerUser] = await db
          .select({ walletAddress: users.walletAddress })
          .from(users)
          .where(eq(users.id, userId))
          .limit(1);

        const report = await reconcileMaonoVault({
          vaultId: vault.id,
          contractAddress: vault.address || null,
          chainId,
          currency: vault.currency || 'cUSD',
          assetDecimals: tokenInfo?.decimals ?? 18,
          ownerWalletAddress: ownerUser?.walletAddress || (req as any).user?.walletAddress || null,
          databaseBalance: vault.balance,
        });

        return res.json({ success: true, reconciliation: report });
      }

      const report = await reconcileSavingsVault({
        vaultId: vault.id,
        contractAddress: vault.address || null,
        chainId,
        currency: vault.currency || 'cUSD',
        decimals: tokenInfo?.decimals ?? 18,
        expectedAssetAddress,
        databaseBalance: vault.balance,
      });

      return res.json({ success: true, reconciliation: report });
    } catch (error) {
      console.error('Failed to reconcile vault:', error);
      return res.status(500).json({ error: 'Failed to reconcile vault' });
    }
  }
);

router.post(
  '/:vaultId/sync',
  authenticate,
  rateLimitPerUser('wallet-vaults-sync', 20, '5min'),
  async (req: Request, res: Response) => {
    try {
      const { vaultId } = req.params;
      const userId = (req as any).user?.id;

      const [vault] = await db
        .select()
        .from(vaults)
        .where(and(eq(vaults.id, vaultId), or(eq(vaults.userId, userId), eq(vaults.ownerId, userId))))
        .limit(1);

      if (!vault) {
        return res.status(404).json({ error: 'Vault not found' });
      }
      if (!vault.address) {
        return res.status(400).json({ error: 'Vault is not deployed on-chain yet' });
      }

      const cfg = (vault.vaultConfig && typeof vault.vaultConfig === 'object'
        ? vault.vaultConfig
        : {}) as Record<string, unknown>;
      const chainId = typeof cfg.chainId === 'number' ? cfg.chainId : 42220;
      const tokenInfo = vault.currency ? TokenRegistry.getToken(vault.currency) : null;
      const networkType = chainId === 44787 || chainId === 31337 ? 'testnet' : 'mainnet';
      const expectedAssetAddress = vault.currency
        ? TokenRegistry.getTokenAddress(vault.currency, networkType) || undefined
        : undefined;

      if (vault.vaultType === 'yield') {
        const [ownerUser] = await db
          .select({ walletAddress: users.walletAddress })
          .from(users)
          .where(eq(users.id, userId))
          .limit(1);

        const indexResult = await indexMaonoVaultEvents({
          vaultId: vault.id,
          userId,
          contractAddress: vault.address,
          chainId,
          tokenSymbol: vault.currency || 'cUSD',
          assetDecimals: tokenInfo?.decimals ?? 18,
        });

        const reconciliation = await reconcileMaonoVault({
          vaultId: vault.id,
          contractAddress: vault.address,
          chainId,
          currency: vault.currency || 'cUSD',
          assetDecimals: tokenInfo?.decimals ?? 18,
          ownerWalletAddress: ownerUser?.walletAddress || (req as any).user?.walletAddress || null,
          databaseBalance: vault.balance,
        });

        return res.json({ success: true, indexing: indexResult, reconciliation });
      }

      const indexResult = await indexSavingsVaultEvents({
        vaultId: vault.id,
        userId,
        contractAddress: vault.address,
        chainId,
        tokenSymbol: vault.currency || 'cUSD',
        tokenDecimals: tokenInfo?.decimals ?? 18,
        tokenAddress: expectedAssetAddress,
      });

      const reconciliation = await reconcileSavingsVault({
        vaultId: vault.id,
        contractAddress: vault.address,
        chainId,
        currency: vault.currency || 'cUSD',
        decimals: tokenInfo?.decimals ?? 18,
        expectedAssetAddress,
        databaseBalance: vault.balance,
      });

      return res.json({ success: true, indexing: indexResult, reconciliation });
    } catch (error) {
      console.error('Failed to sync vault events:', error);
      return res.status(500).json({ error: 'Failed to sync vault events' });
    }
  }
);

router.post(
  '/:vaultId/withdraw',
  authenticate,
  rateLimitPerUser('wallet-vaults-withdraw', 20, '10min'),
  async (req: Request, res: Response) => {
    try {
      const { vaultId } = req.params;
      const userId = (req as any).user?.id;
      const { amount, destination } = req.body;

      if (!amount || !destination) {
        return res.status(400).json({
          error: 'Amount and destination address required',
        });
      }

      // 1. Verify vault exists and belongs to user
      const vaultData = await db
        .select()
        .from(vaults)
        .where(eq(vaults.id, vaultId));

      if (!vaultData || vaultData.length === 0) {
        return res.status(404).json({ error: 'Vault not found' });
      }

      const vault = vaultData[0];

      // Reject DAO vaults on personal endpoint — must go through DAO governance/multisig
      if (vault.daoId || vault.vaultType === 'dao_treasury') {
        return res.status(403).json({
          error: 'DAO vaults require governance and multisig approval',
          code: 'DAO_VAULT_REQUIRES_GOVERNANCE',
          vaultId,
          daoId: vault.daoId,
        });
      }

      // Verify ownership (owner_type should be 'user' and owner_id/user_id should match userId)
      if ((vault.ownerId !== userId && vault.userId !== userId) || vault.ownerType === 'dao') {
        return res.status(403).json({
          error: 'Vault does not belong to you',
          vaultId,
        });
      }

      // 2. Import validators
      const { validateWithdrawalRequest, validateLockExpiration, validateEscrowRelease } = 
        await import('../../../utils/vaultTypeValidators');

      // 3. Validate withdrawal against vault constraints
      const vaultType = (vault.vaultType as any) || 'custom';
      const isDAOVault = false; // Personal vault - no multisig needed

      const validationResult = validateWithdrawalRequest(
        vaultType,
        parseFloat(amount),
        parseFloat(vault.balance || '0'),
        isDAOVault,
        undefined, // No role check for personal vaults
        vault.lockedUntil ?? undefined,
        vault.vaultConfig as Record<string, any> | undefined
      );

      if (!validationResult.allowed) {
        return res.status(400).json({
          error: 'Withdrawal not allowed',
          reason: validationResult.reason,
          lockedUntil: validationResult.lockedUntil,
          minWithdrawal: validationResult.minWithdrawal,
          maxWithdrawal: validationResult.maxWithdrawal,
        });
      }

      // 4. Check if vault is time-locked (for savings/escrow)
      if (vault.lockedUntil) {
        const lockStatus = validateLockExpiration(vaultType, vault.lockedUntil);
        if (lockStatus.isLocked) {
          return res.status(400).json({
            error: 'Vault is locked',
            lockedUntil: lockStatus.lockedUntilDate,
            daysRemaining: lockStatus.daysRemaining,
          });
        }
      }

      // 5. Check escrow release conditions if applicable
      if (vaultType === 'escrow') {
        const escrowStatus = validateEscrowRelease(
          (vault.vaultConfig as any)?.releaseCondition,
          vault.vaultConfig as any
        );
        if (!escrowStatus.canRelease) {
          return res.status(400).json({
            error: 'Escrow condition not met',
            reason: escrowStatus.reason,
          });
        }
      }

      // 6. Create withdrawal transaction
      const txId = randomUUID();
      const newBalance = parseFloat(vault.balance || '0') - parseFloat(amount);

      // Update vault balance
      await db.update(vaults)
        .set({
          balance: newBalance.toString(),
          updatedAt: new Date(),
        })
        .where(eq(vaults.id, vaultId));

      // Create transaction record
      await db.insert(vaultTransactions).values({
        id: txId as any,
        vaultId: vaultId as any,
        userId: userId as any,
        transactionType: 'withdrawal' as any,
        tokenSymbol: vault.currency as any,
        amount: amount as any,
        valueUSD: '0' as any,
        status: 'completed' as any,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as any);

      // 7. Log withdrawal
      await logConsolidatedAuditEvent({
        user_id: userId,
        action: 'personal_vault_withdrawn',
        severity: 'medium',
        details: {
          vaultId,
          vaultType,
          amount,
          destination,
          newBalance,
          txId,
        },
      } as any);

      // 8. Emit WebSocket event for real-time update
      try {
        const wsEmitter = getEventEmitter();
        wsEmitter.emitActivity('vault', vaultId, userId, 'withdrawal_completed', {
          vaultType,
          amount,
          destination,
          newBalance,
          transactionId: txId,
          status: 'completed'
        });
      } catch (wsError) {
        console.warn('Failed to emit WebSocket event for vault withdrawal', wsError);
      }

      res.json({
        success: true,
        vaultId,
        withdrawal: {
          id: txId,
          amount,
          destination,
          newBalance,
          status: 'completed',
          transactionId: txId,
          withdrawnAt: new Date().toISOString(),
        },
      });
    } catch (error) {
      console.error('Personal vault withdrawal error:', error);
      res.status(500).json({ error: 'Failed to process vault withdrawal' });
    }
  }
);

/**
 * GET /v1/wallets/vaults/:vaultId/transactions
 * Get transaction history for personal vault
 */
router.get(
  '/:vaultId/transactions',
  authenticate,
  rateLimitPerUser('wallet-vaults-transactions', 30, '1min'),
  async (req: Request, res: Response) => {
    try {
      const { vaultId } = req.params;
      const userId = (req as any).user?.id;

      const { vault: txVault, forbidden } = await findAuthorizedVault(vaultId, userId, false);
      if (forbidden) {
        return res.status(403).json({ error: forbidden });
      }
      if (!txVault) {
        return res.status(404).json({ error: 'Vault not found' });
      }

      // Query transaction history
      const transactions = await db
        .select()
        .from(vaultTransactions)
        .where(eq(vaultTransactions.vaultId, vaultId));

      res.json({
        success: true,
        vaultId,
        transactionsCount: transactions.length,
        transactions: transactions.map((tx: any) => ({
          id: tx.id,
          type: tx.transactionType,
          amount: tx.amount,
          token: tx.tokenSymbol,
          status: tx.status,
          transactionHash: tx.transactionHash || null,
          metadata: tx.metadata || null,
          createdAt: (tx.timestamp || tx.createdAt)?.toISOString(),
        })),
      });
    } catch (error) {
      console.error('Personal vault transactions error:', error);
      res.status(500).json({ error: 'Failed to get transactions' });
    }
  }
);

export default router;
