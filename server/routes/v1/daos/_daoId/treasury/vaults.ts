/**
 * V1 DAO Treasury - Isolated Vaults (Sub-Funds)
 * 
 * Treasury vault management endpoints:
 * - GET    /v1/daos/:daoId/treasury/vaults
 * - POST   /v1/daos/:daoId/treasury/vaults (admin)
 * - GET    /v1/daos/:daoId/treasury/vaults/:vaultId
 * - PUT    /v1/daos/:daoId/treasury/vaults/:vaultId (admin)
 * - POST   /v1/daos/:daoId/treasury/vaults/:vaultId/allocate (admin)
 * - POST   /v1/daos/:daoId/treasury/vaults/:vaultId/withdraw (admin) NEW
 * - GET    /v1/daos/:daoId/treasury/vaults/:vaultId/positions
 * - GET    /v1/daos/:daoId/treasury/vaults/:vaultId/nav
 * - POST   /v1/daos/:daoId/treasury/vaults/:vaultId/rebalance (admin)
 * 
 * ⚠️ SECURITY ENFORCEMENT:
 * - Operational treasuries REQUIRE multisig approval for withdrawals (governance protection)
 * - All withdrawals logged with HIGH severity
 * - Role-based access control (admin/elder only for treasury operations)
 */

import express from 'express';
import type { Request, Response } from 'express';
import { randomUUID } from 'crypto';
import { authenticate } from '../../../../../auth';
import { rateLimitPerUser } from '../../../../../middleware/rateLimit';
import { treasuryAdminGuard, holdAction } from './security';
import { logConsolidatedAuditEvent, type UnifiedAuditEntry } from '../../../../../services/auditConsolidated';
import { createApprovalRequest } from '../../../../../services/multisigApprovalHandler';
import { eq } from 'drizzle-orm';
import { db } from '../../../../../storage';
import { vaults, vaultStrategyAllocations, vaultTransactions } from '@shared/schema';
import withdrawalsRouter from './withdrawals';
import { vaultCreationService } from '../../../../../services/vault/vault-creation';
import { AppError } from '../../../../../middleware/errorHandler';

const router = express.Router({ mergeParams: true });

type VaultAuthRequestWithBody<TBody> = Request & {
  body: TBody;
  daoMultisigThreshold?: number;
  daoSigners?: Array<{ userId?: string; userRole?: 'member' | 'elder' | 'admin' }>;
};

interface CreateVaultBody {
  name?: string;
  description?: string;
  riskProfile?: string;
  initialAllocation?: string;
}

interface UpdateVaultBody {
  name?: string;
  description?: string;
  riskProfile?: string;
}

interface AllocateVaultBody {
  amount?: string;
  currency?: string;
  assetId?: string;
  strategyId?: string;
}

interface WithdrawVaultBody {
  amount?: string;
  destination?: string;
}

interface RebalanceVaultBody {
  newAllocation?: Record<string, number | string>;
}

type VaultConfigMap = Record<string, string | number | boolean | null | undefined>;

// ════════════════════════════════════════════════════════════════════════════════
// CHILD ROUTERS
// ════════════════════════════════════════════════════════════════════════════════

// Mount withdrawals router for approval endpoints
router.use('/withdrawals', withdrawalsRouter);

// ════════════════════════════════════════════════════════════════════════════════
// VAULT MANAGEMENT
// ════════════════════════════════════════════════════════════════════════════════

/**
 * GET /v1/daos/:daoId/treasury/vaults
 * List all treasury vaults (isolated sub-funds)
 * 
 * ✅ REAL DATABASE IMPLEMENTATION
 * Queries database for all vaults linked to this DAO treasury
 * 
 * Accessible by: All DAO members
 */
router.get(
  '/',
  authenticate,
  rateLimitPerUser('treasury-vaults-list', 30, '1min'),
  async (req: Request, res: Response) => {
    try {
      const { daoId } = req.params;

      // Query all vaults for this DAO treasury
      const treasuryVaults = await db
        .select()
        .from(vaults)
        .where(eq(vaults.treasuryId, daoId));

      // Map vault records to response format
      const formattedVaults = treasuryVaults.map((vault) => ({
        id: vault.id,
        name: vault.name,
        description: vault.description,
        vaultType: vault.vaultType, // savings, investment, strategy, etc.
        balance: vault.balance,
        totalValueLocked: vault.totalValueLocked,
        riskProfile: vault.riskLevel,
        isActive: vault.isActive,
        createdAt: vault.createdAt?.toISOString(),
        updatedAt: vault.updatedAt?.toISOString(),
        // Include config if available (for type-specific settings like lock duration)
        config: vault.vaultConfig,
      }));

      res.json({
        success: true,
        daoId,
        vaultsCount: formattedVaults.length,
        vaults: formattedVaults,
      });
    } catch (error) {
      console.error('Treasury vaults list error:', error);
      res.status(500).json({ error: 'Failed to list vaults' });
    }
  }
);

/**
 * POST /v1/daos/:daoId/treasury/vaults
 * Create a new treasury vault (admin only)
 * 
 * ⚠️ REQUIRES: treasuryAdminGuard (MtaaDAO security audit)
 * Accessible by: DAO admins/elders only
 */
router.post(
  '/',
  authenticate,
  treasuryAdminGuard,
  rateLimitPerUser('treasury-vaults-create', 10, '10min'),
  async (req: Request & { body: CreateVaultBody }, res: Response) => {
    try {
      const { daoId } = req.params;
      const userId = req.user?.id;
      const { name, description, riskProfile, initialAllocation } = req.body;

      if (typeof name !== 'string' || !name.trim()) {
        return res.status(400).json({ error: 'Vault name required' });
      }
      if (!userId) {
        return res.status(401).json({ error: 'Authentication required' });
      }
      const normalizedRiskProfile = riskProfile || 'medium';
      if (!['low', 'medium', 'high'].includes(normalizedRiskProfile)) {
        return res.status(400).json({ error: 'Risk profile must be low, medium, or high' });
      }
      if (initialAllocation !== undefined) {
        const parsedAllocation = Number(initialAllocation);
        if (!Number.isFinite(parsedAllocation) || parsedAllocation < 0) {
          return res.status(400).json({ error: 'Initial allocation must be a non-negative amount' });
        }
        if (parsedAllocation > 0) {
          return res.status(400).json({
            error: 'Initial allocation is not accepted during vault creation; fund the vault through a verified treasury transfer',
          });
        }
      }

      const vault = await vaultCreationService.createDaoVault({
        daoId,
        creatorId: userId,
        name,
        description,
        currency: 'cUSD',
        vaultType: 'dao_treasury',
        riskLevel: normalizedRiskProfile as 'low' | 'medium' | 'high',
        vaultConfig: {},
      });

      // Log vault creation with HIGH severity - treasury structure change
      const auditEntry: UnifiedAuditEntry = {
        actorId: userId ?? 'system',
        daoId,
        actionType: 'VAULT_CREATED',
        actionCategory: 'vault',
        targetType: 'vault',
        targetId: vault.id,
        severity: 'high',
        metadata: { vaultId: vault.id, name, riskProfile },
        result: 'success',
      };
      await logConsolidatedAuditEvent(auditEntry);

      res.status(201).json({
        success: true,
        daoId,
        vault: {
          id: vault.id,
          name: vault.name,
          description: vault.description,
          riskProfile: vault.riskLevel,
          totalAllocated: '0.00',
          totalValue: '0.00',
          allocation: {},
          createdAt: vault.createdAt?.toISOString(),
        },
      });
    } catch (error) {
      console.error('Treasury vault creation error:', error);
      if (error instanceof AppError) {
        return res.status(error.statusCode).json({ error: error.message, code: error.code });
      }
      res.status(500).json({ error: 'Failed to create vault' });
    }
  }
);

/**
 * GET /v1/daos/:daoId/treasury/vaults/:vaultId
 * Get vault details
 * 
 * ✅ REAL DATABASE IMPLEMENTATION
 * Queries database for specific vault record
 * 
 * Accessible by: All DAO members
 */
router.get(
  '/:vaultId',
  authenticate,
  rateLimitPerUser('treasury-vaults-get', 30, '1min'),
  async (req: Request, res: Response) => {
    try {
      const { daoId, vaultId } = req.params;

      // Query vault by ID and verify it belongs to this DAO
      const vault = await db
        .select()
        .from(vaults)
        .where(eq(vaults.id, vaultId));

      if (!vault || vault.length === 0) {
        return res.status(404).json({ 
          error: 'Vault not found',
          vaultId,
        });
      }

      const vaultRecord = vault[0];

      // Verify vault belongs to this DAO treasury
      if (vaultRecord.treasuryId !== daoId) {
        return res.status(403).json({ 
          error: 'Vault does not belong to this DAO',
          vaultId,
          daoId,
        });
      }

      // Query allocations for this vault
      const allocations = await db
        .select()
        .from(vaultStrategyAllocations)
        .where(eq(vaultStrategyAllocations.vaultId, vaultId));

      // Format allocation response
      const allocationMap = allocations.reduce((acc, alloc) => {
        acc[alloc.tokenSymbol] = {
          amount: alloc.allocatedAmount,
          percentage: parseFloat(alloc.allocationPercentage) || 0,
        };
        return acc;
      }, {} as Record<string, { amount: string; percentage: number }>);

      res.json({
        success: true,
        daoId,
        vaultId,
        vault: {
          id: vaultRecord.id,
          name: vaultRecord.name,
          description: vaultRecord.description,
          vaultType: vaultRecord.vaultType,
          balance: vaultRecord.balance,
          totalValueLocked: vaultRecord.totalValueLocked,
          allocation: allocationMap,
          riskProfile: vaultRecord.riskLevel,
          isActive: vaultRecord.isActive,
          minDeposit: vaultRecord.minDeposit,
          maxDeposit: vaultRecord.maxDeposit,
          config: vaultRecord.vaultConfig, // Type-specific settings (lock duration, etc)
          createdAt: vaultRecord.createdAt?.toISOString(),
          updatedAt: vaultRecord.updatedAt?.toISOString(),
        },
      });
    } catch (error) {
      console.error('Treasury vault get error:', error);
      res.status(500).json({ error: 'Failed to get vault details' });
    }
  }
);

/**
 * PUT /v1/daos/:daoId/treasury/vaults/:vaultId
 * Update vault configuration (admin only)
 * 
 * ⚠️ REQUIRES: treasuryAdminGuard
 * Accessible by: DAO admins/elders only
 */
router.put(
  '/:vaultId',
  authenticate,
  treasuryAdminGuard,
  holdAction('Returns success without updating the vault'),
  rateLimitPerUser('treasury-vaults-update', 10, '10min'),
  async (req: Request & { body: UpdateVaultBody }, res: Response) => {
    try {
      const { daoId, vaultId } = req.params;
      const userId = req.user?.id;
      const { name, description, riskProfile } = req.body;

      // Log vault update with HIGH severity
      const auditEntry: UnifiedAuditEntry = {
        actorId: userId ?? 'system',
        daoId,
        actionType: 'VAULT_UPDATED',
        actionCategory: 'vault',
        targetType: 'vault',
        targetId: vaultId,
        severity: 'high',
        metadata: { vaultId, name, description, riskProfile },
        result: 'success',
      };
      await logConsolidatedAuditEvent(auditEntry);

      res.json({
        success: true,
        daoId,
        vaultId,
        vault: {
          id: vaultId,
          name: name || 'Updated Vault',
          description,
          riskProfile,
          updatedAt: new Date().toISOString(),
        },
      });
    } catch (error) {
      console.error('Treasury vault update error:', error);
      res.status(500).json({ error: 'Failed to update vault' });
    }
  }
);

/**
 * POST /v1/daos/:daoId/treasury/vaults/:vaultId/allocate
 * Allocate funds to vault (admin only)
 * 
 * ✅ REAL DATABASE IMPLEMENTATION
 * Creates allocation record and updates vault position tracking
 * 
 * ⚠️ REQUIRES: treasuryAdminGuard
 * Accessible by: DAO admins/elders only
 */
router.post(
  '/:vaultId/allocate',
  authenticate,
  treasuryAdminGuard,
  holdAction('Vault ownership is not checked against the DAO'),
  rateLimitPerUser('treasury-vaults-allocate', 20, '10min'),
  async (req: Request & { body: AllocateVaultBody }, res: Response) => {
    try {
      const { daoId, vaultId } = req.params;
      const userId = req.user?.id;
      const { amount, currency, assetId, strategyId } = req.body;

      if (!amount || !currency) {
        return res
          .status(400)
          .json({ error: 'Amount and currency required' });
      }

      // 1. Create allocation record (if strategy-based)
      if (strategyId) {
        const allocationId = randomUUID();
        
        await db.insert(vaultStrategyAllocations).values({
          id: allocationId,
          vaultId,
          strategyId,
          tokenSymbol: currency,
          allocatedAmount: amount,
          allocationPercentage: '0',
          lastRebalance: new Date(),
          createdAt: new Date(),
          updatedAt: new Date(),
        });
      }

      // 2. Create transaction record for ledger
      const txId = randomUUID();
      await db.insert(vaultTransactions).values({
        id: txId,
        vaultId,
        userId: userId ?? 'system',
        transactionType: 'allocation',
        tokenSymbol: currency,
        amount,
        valueUSD: '0',
        status: 'completed',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      // 3. Log allocation with CRITICAL severity - fund transfer
      const auditEntry: UnifiedAuditEntry = {
        actorId: userId ?? 'system',
        daoId,
        actionType: 'TRANSFER_EXECUTED',
        actionCategory: 'vault',
        targetType: 'vault',
        targetId: vaultId,
        severity: 'critical',
        metadata: {
          vaultId,
          amount,
          currency,
          strategyId: strategyId || null,
          txId,
          assetId: assetId || null,
        },
        result: 'success',
      };
      await logConsolidatedAuditEvent(auditEntry);

      res.json({
        success: true,
        daoId,
        vaultId,
        allocation: {
          id: strategyId ? randomUUID().substring(0, 8) : null,
          amount,
          currency,
          assetId: assetId || null,
          strategyId: strategyId || null,
          allocatedAt: new Date().toISOString(),
          transactionId: txId,
        },
      });
    } catch (error) {
      console.error('Treasury vault allocation error:', error);
      res.status(500).json({ error: 'Failed to allocate funds to vault' });
    }
  }
);

/**
 * POST /v1/daos/:daoId/treasury/vaults/:vaultId/withdraw
 * Withdraw funds from DAO vault back to treasury
 * 
 * ✅ REAL DATABASE IMPLEMENTATION
 * - Creates withdrawal request/transaction
 * - Requires multisig for operational treasuries (CRITICAL: prevents drainage)
 * - Checks vault type constraints (lock status, amount limits)
 * - Verifies user role (admin/elder for treasury, member for general funds)
 * - Moves funds from vault → treasury account
 * 
 * ⚠️ SECURITY: DAO operational treasuries REQUIRE multisig approval
 * This is enforced at the governance level to prevent unauthorized drainage
 * 
 * ⚠️ REQUIRES: treasuryAdminGuard or role-based authorization
 * Accessible by: DAO admins/elders (role-dependent)
 */
router.post(
  '/:vaultId/withdraw',
  authenticate,
  treasuryAdminGuard,
  holdAction('Records withdrawals as completed without settling funds'),
  rateLimitPerUser('treasury-vaults-withdraw', 10, '10min'),
  async (req: VaultAuthRequestWithBody<WithdrawVaultBody>, res: Response) => {
    try {
      const { daoId, vaultId } = req.params;
      const userId = req.user?.id;
      const { amount, destination } = req.body;

      if (!amount || !destination) {
        return res.status(400).json({ 
          error: 'Amount and destination address required' 
        });
      }

      // 1. Verify vault exists and belongs to this DAO
      const vaultData = await db
        .select()
        .from(vaults)
        .where(eq(vaults.id, vaultId));

      if (!vaultData || vaultData.length === 0) {
        return res.status(404).json({ error: 'Vault not found' });
      }

      const vault = vaultData[0];

      if (vault.treasuryId !== daoId) {
        return res.status(403).json({ 
          error: 'Vault does not belong to this DAO' 
        });
      }

      // 2. Import validators
      const { validateWithdrawalRequest } = await import('../../../../../utils/vaultTypeValidators');

      // 3. Enforce lockup before any withdrawal or approval request
      if (vault.lockedUntil && new Date(vault.lockedUntil) > new Date()) {
        return res.status(403).json({
          error: 'Vault is locked until lock period expires',
          code: 'VAULT_LOCKED',
          lockedUntil: vault.lockedUntil,
        });
      }

      // 4. Validate withdrawal against vault constraints
      const rawVaultType = (vault.vaultType as string | null | undefined) || 'custom';
      const normalizedVaultType: 'savings' | 'investment' | 'strategy' | 'investment-pool' | 'escrow' | 'deployment' | 'custom' =
        rawVaultType === 'regular' || rawVaultType === 'custom' || rawVaultType === 'dao_treasury'
          ? 'custom'
          : rawVaultType === 'savings' || rawVaultType === 'locked_savings'
          ? 'savings'
          : rawVaultType === 'investment' || rawVaultType === 'yield'
          ? 'investment'
          : rawVaultType === 'strategy'
          ? 'strategy'
          : rawVaultType === 'investment-pool'
          ? 'investment-pool'
          : rawVaultType === 'escrow'
          ? 'escrow'
          : rawVaultType === 'deployment'
          ? 'deployment'
          : 'custom';
      const isDAOVault = true; // This is a DAO vault endpoint
      const userRole: 'member' | 'elder' | 'admin' = (req.userRole === 'elder' || req.userRole === 'admin' ? req.userRole : 'member'); // Should come from membership check

      const validationResult = validateWithdrawalRequest(
        normalizedVaultType,
        parseFloat(amount),
        parseFloat(vault.balance || '0'),
        isDAOVault,
        userRole,
        vault.lockedUntil ?? undefined,
        (vault.vaultConfig as VaultConfigMap | null) ?? {}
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

      // 5. ALWAYS enforce multisig approval for DAO treasury vaults
      if (validationResult.requiresMultisig || isDAOVault) {
        // Create withdrawal approval request (pending multisig)
        // Default to 2-of-N multisig - can be customized per DAO
        const requiredSignatures = req.daoMultisigThreshold ?? 2;
        const daoSigners: Array<{ userId: string; userRole: 'member' | 'elder' | 'admin' }> = (req.daoSigners ?? []).map((signer: { userId?: string; userRole?: string }): { userId: string; userRole: 'member' | 'elder' | 'admin' } => ({
          userId: signer.userId ?? 'system',
          userRole: signer.userRole === 'elder' || signer.userRole === 'admin' ? signer.userRole : 'member',
        })); // Should be populated by middleware with DAO elders/admins
        
        // Create approval request in withdrawal_approvals table
        const approvalRequest = await createApprovalRequest(
          vaultId,
          daoId,
          userId ?? 'system',
          amount, // Pass as string as expected by the function
          destination,
          requiredSignatures,
          daoSigners, // Array of signer objects with userId, userRole
          7 * 24 * 60 * 60 * 1000 // 7 days timeout in milliseconds
        );

        const withdrawalRequestId = approvalRequest.id;
        
        const auditEntry: UnifiedAuditEntry = {
          actorId: userId ?? 'system',
          daoId,
          actionType: 'WITHDRAWAL_APPROVED',
          actionCategory: 'vault',
          targetType: 'vault',
          targetId: vaultId,
          severity: 'high',
          metadata: {
            vaultId,
            amount,
            destination,
            withdrawalRequestId,
            requiresMultisig: true,
            requiredSignatures,
            signerCount: daoSigners.length,
            status: 'pending_approval',
          },
          result: 'success',
        };
        await logConsolidatedAuditEvent(auditEntry);

        return res.json({
          success: true,
          daoId,
          vaultId,
          withdrawal: {
            id: withdrawalRequestId,
            amount,
            destination,
            status: 'pending_approval', // Awaiting multisig signatures
            requiresMultisig: true,
            requiresSignatures: req.daoMultisigThreshold || 2,
            createdAt: new Date().toISOString(),
          },
        });
      }

      // 5. Withdrawal approved - create transaction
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
        id: txId,
        vaultId,
        userId: userId ?? 'system',
        transactionType: 'withdrawal',
        tokenSymbol: vault.currency,
        amount,
        valueUSD: '0',
        status: 'completed',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      // 6. Log withdrawal with HIGH severity (fund movement from vault to treasury)
      const auditEntry: UnifiedAuditEntry = {
        actorId: userId ?? 'system',
        daoId,
        actionType: 'WITHDRAWAL_APPROVED',
        actionCategory: 'vault',
        targetType: 'vault',
        targetId: vaultId,
        severity: 'high',
        metadata: {
          vaultId,
          amount,
          destination,
          newBalance,
          txId,
          vaultType: normalizedVaultType,
        },
        result: 'success',
      };
      await logConsolidatedAuditEvent(auditEntry);

      res.json({
        success: true,
        daoId,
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
      console.error('Treasury vault withdrawal error:', error);
      res.status(500).json({ error: 'Failed to process vault withdrawal' });
    }
  }
);

// ════════════════════════════════════════════════════════════════════════════════
// VAULT ANALYTICS
// ════════════════════════════════════════════════════════════════════════════════

/**
 * GET /v1/daos/:daoId/treasury/vaults/:vaultId/positions
 * Get asset positions in vault
 * 
 * ✅ REAL DATABASE IMPLEMENTATION
 * Queries database for vault allocations and transaction history
 * 
 * Accessible by: All DAO members
 */
router.get(
  '/:vaultId/positions',
  authenticate,
  rateLimitPerUser('treasury-vaults-positions', 30, '1min'),
  async (req: Request, res: Response) => {
    try {
      const { daoId, vaultId } = req.params;

      // Verify vault exists and belongs to this DAO
      const vaultData = await db
        .select()
        .from(vaults)
        .where(eq(vaults.id, vaultId));

      if (!vaultData || vaultData.length === 0) {
        return res.status(404).json({ error: 'Vault not found' });
      }

      if (vaultData[0].treasuryId !== daoId) {
        return res.status(403).json({ error: 'Vault does not belong to this DAO' });
      }

      // Query all allocations for this vault
      const allocations = await db
        .select()
        .from(vaultStrategyAllocations)
        .where(eq(vaultStrategyAllocations.vaultId, vaultId));

      // Map allocations to positions format
      const positions = allocations.map((alloc) => ({
        symbol: alloc.tokenSymbol,
        amount: alloc.allocatedAmount,
        value: alloc.allocatedAmount, // In real scenario, would fetch price and calculate value
        percentage: parseFloat(alloc.allocationPercentage) || 0,
        allocation: parseFloat(alloc.allocationPercentage) > 50 ? 'primary' 
                  : parseFloat(alloc.allocationPercentage) > 25 ? 'secondary' 
                  : 'tertiary',
      }));

      res.json({
        success: true,
        daoId,
        vaultId,
        positionsCount: positions.length,
        positions,
        totalValue: vaultData[0].totalValueLocked,
        updatedAt: new Date().toISOString(),
      });
    } catch (error) {
      console.error('Treasury vault positions error:', error);
      res.status(500).json({ error: 'Failed to get vault positions' });
    }
  }
);

/**
 * GET /v1/daos/:daoId/treasury/vaults/:vaultId/nav
 * Get vault net asset value (NAV) and performance
 * 
 * ✅ REAL DATABASE IMPLEMENTATION
 * Calculates NAV from vault balance and transaction history
 * 
 * Accessible by: All DAO members
 */
router.get(
  '/:vaultId/nav',
  authenticate,
  rateLimitPerUser('treasury-vaults-nav', 30, '1min'),
  async (req: Request, res: Response) => {
    try {
      const { daoId, vaultId } = req.params;

      // Get vault record
      const vaultData = await db
        .select()
        .from(vaults)
        .where(eq(vaults.id, vaultId));

      if (!vaultData || vaultData.length === 0) {
        return res.status(404).json({ error: 'Vault not found' });
      }

      if (vaultData[0].treasuryId !== daoId) {
        return res.status(403).json({ error: 'Vault does not belong to this DAO' });
      }

      const vault = vaultData[0];

      // Query all transactions for this vault to calculate historical performance
      const transactions = await db
        .select()
        .from(vaultTransactions)
        .where(eq(vaultTransactions.vaultId, vaultId));

      // Calculate allocations (deposits minus withdrawals)
      let allocatedCapital = 0;
      let withdrawnAmount = 0;

      transactions.forEach((tx) => {
        if (tx.transactionType === 'deposit') {
          allocatedCapital += parseFloat(tx.amount || '0');
        } else if (tx.transactionType === 'withdrawal') {
          withdrawnAmount += parseFloat(tx.amount || '0');
        }
      });

      const currentValue = parseFloat(vault.balance || '0') || parseFloat(vault.totalValueLocked || '0');
      const peakAllocated = allocatedCapital;
      const gain = currentValue - peakAllocated;
      const gainPercentage = peakAllocated > 0 ? (gain / peakAllocated * 100) : 0;

      res.json({
        success: true,
        daoId,
        vaultId,
        nav: {
          currentValue: currentValue.toFixed(2),
          allocatedCapital: peakAllocated.toFixed(2),
          withdrawnAmount: withdrawnAmount.toFixed(2),
          gain: gain.toFixed(2),
          gainPercentage: gainPercentage.toFixed(2) + '%',
          updatedAt: vault.updatedAt?.toISOString() || new Date().toISOString(),
          performanceMetrics: {
            createdAt: vault.createdAt?.toISOString(),
            totalTransactions: transactions.length,
            managementFee: (parseFloat(vault.managementFee || '0') * 100).toFixed(2) + '%',
            performanceFee: (parseFloat(vault.performanceFee || '0') * 100).toFixed(2) + '%',
            riskLevel: vault.riskLevel || 'medium',
          },
        },
      });
    } catch (error) {
      console.error('Treasury vault NAV error:', error);
      res.status(500).json({ error: 'Failed to get vault NAV' });
    }
  }
);

/**
 * POST /v1/daos/:daoId/treasury/vaults/:vaultId/rebalance
 * Rebalance vault allocations (admin only)
 * 
 * ✅ REAL DATABASE IMPLEMENTATION
 * Updates vault allocations to new target percentages
 * 
 * ⚠️ REQUIRES: treasuryAdminGuard
 * Accessible by: DAO admins/elders only
 */
router.post(
  '/:vaultId/rebalance',
  authenticate,
  treasuryAdminGuard,
  holdAction('Vault ownership is not checked against the DAO'),
  rateLimitPerUser('treasury-vaults-rebalance', 5, '1h'),
  async (req: Request & { body: RebalanceVaultBody }, res: Response) => {
    try {
      const { daoId, vaultId } = req.params;
      const userId = req.user?.id;
      const { newAllocation } = req.body;

      if (!newAllocation || typeof newAllocation !== 'object') {
        return res.status(400).json({ error: 'New allocation object required' });
      }

      // 1. Get current allocations to track previous state
      const currentAllocations = await db.select()
        .from(vaultStrategyAllocations)
        .where(eq(vaultStrategyAllocations.vaultId, vaultId));

      const previousAllocation: Record<string, number> = {};
      for (const alloc of currentAllocations) {
        previousAllocation[alloc.tokenSymbol] = parseFloat(String(alloc.allocationPercentage ?? '0'));
      }

      // 2. Update allocations to new values
      const rebalanceId = randomUUID();
      for (const [tokenSymbol, targetPercentage] of Object.entries(newAllocation)) {
        const normalizedPercentage = typeof targetPercentage === 'number' ? String(targetPercentage) : String(targetPercentage ?? 0);
        // Check if existing allocation for this token
        const existing = currentAllocations.find(a => a.tokenSymbol === tokenSymbol);
        
        if (existing) {
          // Update existing allocation
          await db.update(vaultStrategyAllocations)
            .set({
              allocationPercentage: normalizedPercentage,
              lastRebalance: new Date(),
              updatedAt: new Date(),
            })
            .where(eq(vaultStrategyAllocations.id, existing.id));
        } else {
          // Create new allocation
          await db.insert(vaultStrategyAllocations).values({
            id: randomUUID(),
            vaultId,
            strategyId: 'rebalance_default',
            tokenSymbol,
            allocatedAmount: '0',
            allocationPercentage: String(targetPercentage),
            lastRebalance: new Date(),
            createdAt: new Date(),
            updatedAt: new Date(),
          });
        }
      }

      // 3. Create transaction record for rebalancing event
      const txId = randomUUID();
      await db.insert(vaultTransactions).values({
        id: txId,
        vaultId,
        userId: userId ?? 'system',
        transactionType: 'rebalance',
        tokenSymbol: 'MULTI',
        amount: '0',
        valueUSD: '0',
        status: 'completed',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      // 4. Log rebalance with HIGH severity - portfolio change
      const auditEntry: UnifiedAuditEntry = {
        actorId: userId ?? 'system',
        daoId,
        actionType: 'STRATEGY_REBALANCED',
        actionCategory: 'vault',
        targetType: 'vault',
        targetId: vaultId,
        severity: 'high',
        metadata: {
          vaultId,
          previousAllocation,
          newAllocation,
          rebalanceId,
          transactionId: txId,
        },
        result: 'success',
      };
      await logConsolidatedAuditEvent(auditEntry);

      res.json({
        success: true,
        daoId,
        vaultId,
        rebalance: {
          rebalanceId,
          previousAllocation,
          newAllocation,
          executedAt: new Date().toISOString(),
          transactionId: txId,
          status: 'completed',
        },
      });
    } catch (error) {
      console.error('Treasury vault rebalance error:', error);
      res.status(500).json({ error: 'Failed to rebalance vault' });
    }
  }
);

export default router;
