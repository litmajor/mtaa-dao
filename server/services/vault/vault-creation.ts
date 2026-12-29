/**
 * Vault Service - Creation Module
 * 
 * Handles vault creation, initialization, and setup
 */

import { ethers } from 'ethers';
import { db } from '../../db';
import { daos, daoMemberships, daoSettings, daoTreasuryDeployments, vaults, vaultPerformance, vaultRiskAssessments, vaultTokenHoldings, users } from '../../../shared/schema';
import { TokenRegistry, YIELD_STRATEGIES } from '../../../shared/tokenRegistry';
import { getVaultArchitectureMeta } from '../../../shared/vaultArchitecture';
import { resolveExpectedFactoryAddress } from './vault-deployment-verifier';
import { Logger } from "../../utils/logger";
import { getErrorMessage } from '../../utils/errorUtils';
import { AppError, ValidationError } from "../../middleware/errorHandler";
import { retryWithExponentialBackoff } from '../../middleware/retryStrategy';
import { z } from "zod";
import { createVaultSchema } from './types';
import type { CreateVaultRequest } from './types';
import type { Vault } from '../../../shared/schema';
import { and, eq, gte, isNull, lte, or, sql } from 'drizzle-orm';
import treasuryConfig from '../../config/treasury';

export interface CreateDaoVaultRequest {
  daoId: string;
  creatorId: string;
  name: string;
  description?: string;
  currency: string;
  vaultType: string;
  riskLevel: 'low' | 'medium' | 'high';
  yieldStrategy?: string;
  minDeposit?: string;
  maxDeposit?: string;
  lockedUntil?: Date | null;
  vaultConfig?: Record<string, unknown>;
  allocations?: Array<{ symbol: string }>;
}

export function assertDaoVaultCapacity(currentCount: number, maxVaults: number): void {
  if (
    !Number.isSafeInteger(currentCount) ||
    currentCount < 0 ||
    !Number.isSafeInteger(maxVaults) ||
    maxVaults < 1
  ) {
    throw new ValidationError('DAO vault capacity values are invalid');
  }
  if (currentCount >= maxVaults) {
    throw new ValidationError(`DAO vault limit reached (${currentCount}/${maxVaults})`);
  }
}

/**
 * VaultCreationService - Handles vault creation and initialization
 */
export class VaultCreationService {
  /**
   * Create a DAO vault under a DAO row lock so concurrent requests cannot
   * exceed the configured per-DAO cap.
   */
  async createDaoVault(request: CreateDaoVaultRequest): Promise<Vault> {
    if (typeof request.name !== 'string' || !request.name.trim()) {
      throw new ValidationError('Vault name is required');
    }
    if (typeof request.currency !== 'string' || !TokenRegistry.getToken(request.currency)) {
      throw new ValidationError(`Unsupported token: ${request.currency}`);
    }
    if (
      typeof request.vaultType !== 'string' ||
      !['regular', 'savings', 'locked_savings', 'yield', 'dao_treasury'].includes(request.vaultType)
    ) {
      throw new ValidationError(`Invalid vault type: ${request.vaultType}`);
    }
    if (!['low', 'medium', 'high'].includes(request.riskLevel)) {
      throw new ValidationError(`Invalid vault risk level: ${request.riskLevel}`);
    }
    if (request.allocations?.some(
      (allocation) => typeof allocation.symbol !== 'string' || !allocation.symbol.trim(),
    )) {
      throw new ValidationError('Vault allocation symbols must be non-empty');
    }

    const newVault = await db.transaction(async (tx) => {
      const [dao] = await tx.select({
        id: daos.id,
        chamaTreasuryAddress: daos.chamaTreasuryAddress,
      })
        .from(daos)
        .where(eq(daos.id, request.daoId))
        .for('update')
        .limit(1);
      if (!dao) {
        throw new ValidationError('DAO not found');
      }

      const [membership] = await tx.select({
        role: daoMemberships.role,
        status: daoMemberships.status,
        isBanned: daoMemberships.isBanned,
        isAdmin: daoMemberships.isAdmin,
        isElder: daoMemberships.isElder,
      })
        .from(daoMemberships)
        .where(and(
          eq(daoMemberships.daoId, request.daoId),
          eq(daoMemberships.userId, request.creatorId),
        ))
        .limit(1);
      if (
        !membership ||
        membership.status !== 'approved' ||
        membership.isBanned ||
        !['admin', 'elder'].includes((membership.role || '').toLowerCase()) &&
          membership.isAdmin !== true &&
          membership.isElder !== true
      ) {
        throw new AppError('Only approved DAO administrators and elders can create DAO vaults', 403);
      }

      const [vaultCount] = await tx.select({
        count: sql<number>`CAST(COUNT(*) AS INTEGER)`,
      })
        .from(vaults)
        .where(and(
          or(eq(vaults.daoId, request.daoId), eq(vaults.treasuryId, request.daoId)),
          or(eq(vaults.isActive, true), isNull(vaults.isActive)),
        ));
      const currentCount = Number(vaultCount?.count ?? 0);
      const maxVaults = treasuryConfig.vaults.maxVaultsPerDAO;
      assertDaoVaultCapacity(currentCount, maxVaults);

      let canonicalTreasuryAddress = dao.chamaTreasuryAddress || null;
      if (!canonicalTreasuryAddress) {
        const [dep] = await tx
          .select({ address: daoTreasuryDeployments.address, status: daoTreasuryDeployments.status })
          .from(daoTreasuryDeployments)
          .where(eq(daoTreasuryDeployments.daoId, request.daoId))
          .limit(1);
        if (dep?.status === 'deployed' && dep.address) {
          canonicalTreasuryAddress = dep.address;
        }
      }
      const archMeta = getVaultArchitectureMeta(request.vaultType, canonicalTreasuryAddress);
      const isDaoYieldVault = request.vaultType === 'yield';

      let daoOwnerAddress: string | null = null;
      let authorizedOperator: string | null = null;
      let deploymentRef: string | null = null;
      let chainId = typeof request.vaultConfig?.chainId === 'number' ? request.vaultConfig.chainId : 42220;
      let factoryAddress: string | null = null;
      let assetAddress: string | null = null;

      if (isDaoYieldVault) {
        if (!canonicalTreasuryAddress || !/^0x[a-fA-F0-9]{40}$/.test(canonicalTreasuryAddress)) {
          throw new ValidationError('DAO must have a deployed ChamaTreasury address before creating a DAO MaonoVault');
        }

        const networkType = chainId === 44787 || chainId === 31337 ? 'testnet' : 'mainnet';
        factoryAddress = resolveExpectedFactoryAddress('yield', chainId);
        if (!factoryAddress) {
          throw new ValidationError(`MaonoVaultFactory is not configured for chainId ${chainId}`);
        }
        assetAddress = TokenRegistry.getTokenAddress(request.currency, networkType) || null;
        if (!assetAddress) {
          throw new ValidationError(`Asset ${request.currency} is not supported on chainId ${chainId}`);
        }

        // Derive canonical DaoVaultController from server-side daoSettings if bound
        const [ctrlSetting] = await tx
          .select({ settingValue: daoSettings.settingValue })
          .from(daoSettings)
          .where(and(eq(daoSettings.daoId, request.daoId), eq(daoSettings.settingKey, 'dao_vault_controller')))
          .limit(1);
        const serverController =
          typeof (ctrlSetting?.settingValue as any)?.address === 'string'
            ? String((ctrlSetting?.settingValue as any).address)
            : typeof ctrlSetting?.settingValue === 'string'
            ? ctrlSetting.settingValue
            : '';

        const clientDaoOwner = typeof request.vaultConfig?.daoOwnerAddress === 'string'
          ? request.vaultConfig.daoOwnerAddress.trim()
          : '';

        if (serverController && /^0x[a-fA-F0-9]{40}$/.test(serverController)) {
          if (clientDaoOwner && clientDaoOwner.toLowerCase() !== serverController.toLowerCase()) {
            throw new ValidationError('Client-supplied controller address does not match canonical DAO controller');
          }
          daoOwnerAddress = serverController;
        } else {
          if (!/^0x[a-fA-F0-9]{40}$/.test(clientDaoOwner)) {
            throw new ValidationError('Valid DAO-controlled DaoVaultController address is required for DAO MaonoVault');
          }
          if (clientDaoOwner.toLowerCase() === canonicalTreasuryAddress.toLowerCase()) {
            throw new ValidationError('DAO MaonoVault owner must be the DaoVaultController, not ChamaTreasury directly');
          }
          daoOwnerAddress = clientDaoOwner;
        }

        const [creatorUser] = await tx
          .select({ walletAddress: users.walletAddress })
          .from(users)
          .where(eq(users.id, request.creatorId))
          .limit(1);
        if (creatorUser?.walletAddress && creatorUser.walletAddress.toLowerCase() === daoOwnerAddress.toLowerCase()) {
          throw new ValidationError('DAO MaonoVault owner cannot be the initiating creator personal wallet');
        }

        authorizedOperator = daoOwnerAddress;
        const requestedRef = typeof request.vaultConfig?.deploymentRef === 'string'
          ? request.vaultConfig.deploymentRef.trim()
          : '';
        if (requestedRef) {
          if (!/^0x[a-fA-F0-9]{64}$/.test(requestedRef)) {
            throw new ValidationError('deploymentRef must be a 32-byte hex string (0x...)');
          }
          const existingDaoVaults = await tx
            .select()
            .from(vaults)
            .where(and(eq(vaults.daoId, request.daoId), eq(vaults.vaultType, 'yield')));
          const dup = existingDaoVaults.find(
            (v) => String((v.vaultConfig as any)?.deploymentRef || '').toLowerCase() === requestedRef.toLowerCase(),
          );
          if (dup) {
            return dup;
          }
          deploymentRef = requestedRef;
        } else {
          deploymentRef = ethers.keccak256(
            ethers.toUtf8Bytes(`dao-maono:${request.daoId}:${request.name.trim()}:${Date.now()}:${Math.random()}`),
          );
        }
      }

      const [createdVault] = await tx.insert(vaults)
        .values({
          name: request.name.trim(),
          description: request.description,
          userId: null,
          daoId: request.daoId,
          treasuryId: request.daoId,
          address: isDaoYieldVault ? null : canonicalTreasuryAddress,
          status: isDaoYieldVault ? 'DEPLOYMENT_PENDING' : 'ACTIVE',
          creatorId: request.creatorId,
          currency: request.currency,
          vaultType: request.vaultType,
          riskLevel: request.riskLevel,
          yieldStrategy: request.yieldStrategy,
          minDeposit: request.minDeposit || '0',
          maxDeposit: request.maxDeposit,
          lockedUntil: request.lockedUntil,
          isActive: isDaoYieldVault ? false : true,
          ownerType: 'dao',
          ownerId: request.daoId,
          vaultConfig: {
            ...(request.vaultConfig || {}),
            custodyModel: archMeta.category,
            canonicalTreasuryBound: Boolean(canonicalTreasuryAddress),
            ownershipType: 'DAO',
            beneficiaryDaoId: request.daoId,
            beneficiaryTreasuryAddress: canonicalTreasuryAddress,
            creatorId: request.creatorId,
            ...(isDaoYieldVault
              ? {
                  chainId,
                  factoryAddress,
                  assetAddress,
                  expectedFactoryType: 'MaonoVaultFactory',
                  vaultOwnerAddress: daoOwnerAddress,
                  authorizedOperator,
                  deploymentRef,
                  deploymentStatus: 'deployment_pending',
                  deploymentVerified: false,
                }
              : {}),
          },
        })
        .returning();

      if (request.allocations?.length) {
        await tx.insert(vaultTokenHoldings).values(
          request.allocations.map((allocation) => ({
            vaultId: createdVault.id,
            tokenSymbol: allocation.symbol,
            balance: '0',
            valueUSD: '0',
          })),
        );
      }

      return createdVault;
    });

    await this.initializePerformanceTracking(newVault.id);
    await this.performInitialRiskAssessment(newVault.id);
    Logger.getLogger().info(`DAO vault created successfully: ${newVault.id}`);
    return newVault;
  }

  /**
   * Create a new vault
   */
  async createVault(request: CreateVaultRequest): Promise<Vault> {
    try {
      const validatedRequest = createVaultSchema.parse(request);

      // Validate ownership
      if (!validatedRequest.userId && !validatedRequest.daoId) {
        throw new ValidationError('Either userId or daoId must be specified');
      }

      if (validatedRequest.userId && validatedRequest.daoId) {
        throw new ValidationError('Cannot specify both userId and daoId');
      }

      // ✅ IMPROVED: Validate wallet exists for personal vaults with retry logic
      if (validatedRequest.userId) {
        const hasWallet = await retryWithExponentialBackoff(
          () => this.validateUserWallet(validatedRequest.userId!),
          {
            maxRetries: 3,
            initialDelayMs: 100,
            maxDelayMs: 2000,
            backoffMultiplier: 2,
          }
        );

        if (!hasWallet) {
          throw new ValidationError(
            'Wallet connection required. Please connect your wallet (MetaMask, WalletConnect, or Minipay) ' +
            'from the Wallet page before creating a vault.'
          );
        }
      }

      // Check vault limits for personal vaults
      if (validatedRequest.userId) {
        const { userSubscriptionService } = await import('../userSubscriptionService');
        const canCreate = await userSubscriptionService.canCreateVault(validatedRequest.userId);
        if (!canCreate.allowed) {
          throw new ValidationError(canCreate.reason || 'Vault limit reached');
        }
      }

      // Validate token
      const token = TokenRegistry.getToken(validatedRequest.primaryCurrency);
      if (!token) {
        throw new ValidationError(`Unsupported token: ${validatedRequest.primaryCurrency}`);
      }

      // Validate yield strategy if provided
      if (validatedRequest.yieldStrategy && !YIELD_STRATEGIES[validatedRequest.yieldStrategy]) {
        throw new ValidationError(`Invalid yield strategy: ${validatedRequest.yieldStrategy}`);
      }

      // Validate min/max deposit amounts
      if (validatedRequest.minDeposit) {
        ethers.parseUnits(validatedRequest.minDeposit, token.decimals);
      }
      if (validatedRequest.maxDeposit) {
        ethers.parseUnits(validatedRequest.maxDeposit, token.decimals);
      }
      if (validatedRequest.minDeposit && validatedRequest.maxDeposit && 
          ethers.parseUnits(validatedRequest.minDeposit, token.decimals) > ethers.parseUnits(validatedRequest.maxDeposit, token.decimals)) {
        throw new ValidationError("Minimum deposit cannot be greater than maximum deposit");
      }

      // Calculate lockedUntil for locked_savings vaults
      let lockedUntil = null;
      if (validatedRequest.vaultType === 'locked_savings') {
        const lockDurationDays = 30; // Default 30 days lock period
        lockedUntil = new Date(Date.now() + lockDurationDays * 24 * 60 * 60 * 1000);
      }

      if (validatedRequest.daoId) {
        if (!validatedRequest.creatorId) {
          throw new ValidationError('Creator ID is required for DAO vault creation');
        }
        return await this.createDaoVault({
          daoId: validatedRequest.daoId,
          creatorId: validatedRequest.creatorId,
          name: validatedRequest.name,
          description: validatedRequest.description,
          currency: validatedRequest.primaryCurrency,
          vaultType: validatedRequest.vaultType,
          riskLevel: validatedRequest.riskLevel,
          yieldStrategy: validatedRequest.yieldStrategy,
          minDeposit: validatedRequest.minDeposit,
          maxDeposit: validatedRequest.maxDeposit,
          lockedUntil,
        });
      }

      const requiresOnChain = ['savings', 'locked_savings', 'yield'].includes(validatedRequest.vaultType);
      const boundAddress = null; // Never trust unverified client contractAddress on creation
      const pendingOnChain = requiresOnChain;
      const archMeta = getVaultArchitectureMeta(validatedRequest.vaultType, boundAddress);
      const [newVault] = await db.insert(vaults).values({
        name: validatedRequest.name,
        description: validatedRequest.description,
        userId: validatedRequest.userId || null,
        daoId: validatedRequest.daoId || null,
        creatorId: validatedRequest.userId, // Track vault creator
        address: boundAddress,
        currency: validatedRequest.primaryCurrency,
        vaultType: validatedRequest.vaultType,
        yieldStrategy: validatedRequest.yieldStrategy,
        riskLevel: validatedRequest.riskLevel,
        minDeposit: validatedRequest.minDeposit || '0',
        maxDeposit: validatedRequest.maxDeposit,
        lockedUntil: lockedUntil,
        status: pendingOnChain ? 'DEPLOYMENT_PENDING' : 'ACTIVE',
        isActive: !pendingOnChain,
        ownerType: 'user',
        vaultConfig: {
          custodyModel: archMeta.category,
          isOnChainLocked: false,
          goalOnlyLock: false,
          requiresOnChainDeployment: requiresOnChain,
          expectedFactoryType: validatedRequest.vaultType === 'yield' ? 'MaonoVaultFactory' : requiresOnChain ? 'SavingsVaultFactory' : null,
          ...(validatedRequest.chainId ? { chainId: validatedRequest.chainId } : {}),
          ...(validatedRequest.factoryAddress ? { factoryAddress: validatedRequest.factoryAddress } : {}),
          deploymentStatus: pendingOnChain ? 'deployment_pending' : 'configured',
          deploymentVerified: false,
        },
      }).returning();

      // Initialize performance tracking
      await this.initializePerformanceTracking(newVault.id);

      // Perform initial risk assessment
      await this.performInitialRiskAssessment(newVault.id);

      Logger.getLogger().info(`Vault created successfully: ${newVault.id}`);

      return newVault;
    } catch (error) {
      const msg = getErrorMessage(error);
      Logger.getLogger().error(`Failed to create vault: ${msg}`, error);
      if (error instanceof z.ZodError) {
        throw new ValidationError(`Invalid input for creating vault: ${error.errors.map(e => `${e.path.join('.')}: ${e.message}`).join(', ')}`);
      }
      if (error instanceof AppError) {
        throw error;
      }
      throw new AppError(msg, 500);
    }
  }

  /**
   * Validate that user has a connected wallet
   * @param userId - User ID to check
   * @returns true if user has connected wallet, false otherwise
   */
  private async validateUserWallet(userId: string): Promise<boolean> {
    try {
      const user = await db.query.users.findFirst({
        where: eq(users.id, userId),
        columns: {
          walletAddress: true
        }
      });

      if (user?.walletAddress) return true;
      // A wallet registered through the signed flow counts too.
      const registered = await db.execute(
        sql`SELECT 1 FROM wallets WHERE user_id = ${userId} AND verified_at IS NOT NULL AND is_active = true AND dao_id IS NULL LIMIT 1`,
      );
      return registered.rows.length > 0;
    } catch (error) {
      Logger.getLogger().error(`Error validating wallet for user ${userId}:`, error);
      return false;
    }
  }

  /**
   * Initialize performance tracking for a new vault
   */
  private async initializePerformanceTracking(vaultId: string): Promise<void> {
    try {
      const startOfDay = new Date();
      startOfDay.setHours(0, 0, 0, 0);
      const endOfDay = new Date();
      endOfDay.setHours(23, 59, 59, 999);

      // Check if performance record already exists for today to avoid duplicates
      const existingPerformance = await db.query.vaultPerformance.findFirst({
        where: and(
          eq(vaultPerformance.vaultId, vaultId),
          gte(vaultPerformance.createdAt, startOfDay),
          lte(vaultPerformance.createdAt, endOfDay)
        )
      });

      if (!existingPerformance) {
        await db.insert(vaultPerformance).values({
          vaultId,
          period: 'daily',
          periodStart: startOfDay,
          periodEnd: endOfDay,
          startingValue: '0',
          endingValue: '0',
          yield: '0',
          yieldPercentage: '0'
        });
      }
    } catch (error) {
      const msg = getErrorMessage(error);
      Logger.getLogger().error(`Failed to initialize performance tracking for vault ${vaultId}: ${msg}`, error);
      // This is a non-critical operation, so we log but don't throw
    }
  }

  /**
   * Perform initial risk assessment for a newly created vault
   */
  private async performInitialRiskAssessment(vaultId: string): Promise<void> {
    try {
      const vault = await db.query.vaults.findFirst({
        where: eq(vaults.id, vaultId)
      });

      if (!vault) {
        throw new ValidationError(`Vault ${vaultId} not found`);
      }

      // Initial risk assessment for new vaults
      const overallRiskScore = vault.riskLevel === 'low' ? 30 : vault.riskLevel === 'medium' ? 50 : 70;

      await db.insert(vaultRiskAssessments).values({
        vaultId: vaultId,
        overallRiskScore,
        liquidityRisk: 20,
        smartContractRisk: 15,
        marketRisk: 25,
        concentrationRisk: 10,
        protocolRisk: 5,
        riskFactors: JSON.stringify({
          newVault: true,
          zeroBalance: true,
          noStrategy: !vault.yieldStrategy
        }),
        recommendations: JSON.stringify([
          'Monitor vault performance once deposits are made',
          'Consider enabling yield strategy for better returns',
          'Review risk level quarterly'
        ]),
        nextAssessmentDue: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        assessedBy: vault.userId || vault.daoId || 'system'
      });

      Logger.getLogger().info(`Initial risk assessment completed for vault ${vaultId}`);
    } catch (error) {
      const msg = getErrorMessage(error);
      Logger.getLogger().error(`Failed to perform initial risk assessment for vault ${vaultId}: ${msg}`, error);
      // Non-critical operation, don't throw
    }
  }
}

// Export singleton instance
export const vaultCreationService = new VaultCreationService();
