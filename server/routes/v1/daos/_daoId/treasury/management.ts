/**
 * V1 DAO Treasury - Management (Limits & Whitelist)
 * 
 * Treasury policy endpoints:
 * - GET    /v1/daos/:daoId/treasury/management/whitelist
 * - POST   /v1/daos/:daoId/treasury/management/whitelist/request
 * - POST   /v1/daos/:daoId/treasury/management/whitelist/:entryId/approve (admin only)
 * - GET    /v1/daos/:daoId/treasury/management/limits
 * - PUT    /v1/daos/:daoId/treasury/management/limits (admin only)
 */

import express, { type Request, type Response } from 'express';
import { authenticate } from '../../../../../auth';
import { rateLimitPerUser } from '../../../../../middleware/rateLimit';
import { treasuryAdminGuard, holdAction } from './security';
import { logConsolidatedAuditEvent } from '../../../../../services/auditConsolidated';
import {
  TreasuryLimitValidationError,
  TreasuryValidationService,
} from '../../../../../services/treasuryValidationService';

const router = express.Router({ mergeParams: true });

// ════════════════════════════════════════════════════════════════════════════════
// WHITELIST MANAGEMENT
// ════════════════════════════════════════════════════════════════════════════════

/**
 * GET /v1/daos/:daoId/treasury/management/whitelist
 * Get treasury whitelist
 * 
 * Accessible by: All DAO members (read-only)
 */
router.get(
  '/whitelist',
  authenticate,
  rateLimitPerUser('treasury-whitelist', 30, '1min'),
  async (req: Request, res: Response) => {
    try {
      const { daoId } = req.params;

      res.json({
        success: true,
        daoId,
        whitelist: [],
      });
    } catch (error) {
      console.error('Treasury whitelist error:', error);
      res.status(500).json({ error: 'Failed to get whitelist' });
    }
  }
);

/**
 * POST /v1/daos/:daoId/treasury/management/whitelist/request
 * Request whitelist entry (for transfers to new addresses)
 * 
 * Accessible by: All DAO members
 */
router.post(
  '/whitelist/request',
  authenticate,
  rateLimitPerUser('treasury-whitelist-request', 10, '10min'),
  async (req: Request, res: Response) => {
    try {
      const { daoId } = req.params;
      const userId = (req as any).user?.id;
      const { address, name, reason } = req.body;

      if (!address) {
        return res.status(400).json({ error: 'Address required' });
      }

      // Log whitelist request
      await logConsolidatedAuditEvent({
        dao_id: daoId,
        user_id: userId,
        action: 'whitelist_entry_requested',
        severity: 'medium',
        details: { address, name, reason },
      } as any);

      res.status(201).json({
        success: true,
        daoId,
        requestId: `wl_req_${Date.now()}`,
        address,
        name,
        status: 'pending',
        requiredApprovals: 1,
      });
    } catch (error) {
      console.error('Treasury whitelist request error:', error);
      res.status(500).json({ error: 'Failed to submit whitelist request' });
    }
  }
);

/**
 * POST /v1/daos/:daoId/treasury/management/whitelist/:entryId/approve
 * Approve whitelist entry (admin only)
 * 
 * ⚠️ REQUIRES: treasuryAdminGuard (MtaaDAO security audit)
 * Accessible by: DAO admins/elders only
 */
router.post(
  '/whitelist/:entryId/approve',
  authenticate,
  treasuryAdminGuard,
  holdAction('Returns success without saving the approval'),
  rateLimitPerUser('treasury-whitelist-approve', 20, '10min'),
  async (req: Request, res: Response) => {
    try {
      const { daoId, entryId } = req.params;
      const userId = (req as any).user?.id;
      const { approved, comment } = req.body;

      // Log approval with HIGH severity - whitelist changes affect treasury transfers
      await logConsolidatedAuditEvent({
        dao_id: daoId,
        user_id: userId,
        action: 'whitelist_entry_approved',
        severity: 'high',
        details: { entryId, approved, comment },
      } as any);

      res.json({
        success: true,
        entryId,
        approved,
        comment,
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      console.error('Treasury whitelist approve error:', error);
      res.status(500).json({ error: 'Failed to approve whitelist entry' });
    }
  }
);

// ════════════════════════════════════════════════════════════════════════════════
// TREASURY LIMITS
// ════════════════════════════════════════════════════════════════════════════════

/**
 * GET /v1/daos/:daoId/treasury/management/limits
 * Get treasury spending limits
 * 
 * Accessible by: All DAO members (read-only)
 */
router.get(
  '/limits',
  authenticate,
  rateLimitPerUser('treasury-limits', 30, '1min'),
  async (req: Request, res: Response) => {
    try {
      const { daoId } = req.params;

      const limits = await TreasuryValidationService.getTreasuryLimits(daoId);
      const formatLimit = (value: number | null) => value === null ? null : value.toFixed(2);
      res.json({
        success: true,
        daoId,
        limits: {
          dailyCapPercentage: limits.dailyCapPercentage,
          dailyWithdrawalLimit: formatLimit(limits.dailyCapUSD),
          monthlyWithdrawalLimit: formatLimit(limits.monthlyCapUSD),
          singleTransferMaxPercentage: limits.singleTransferMaxPercentage,
          perTransactionLimit: formatLimit(limits.singleTransferMaxUSD),
          singleApprovalThreshold: formatLimit(limits.multisigThreshold),
          multiSigThreshold: formatLimit(limits.multisigThreshold),
          multisigThresholdUSD: formatLimit(limits.multisigThreshold),
          multisigRequiredSignatures: limits.multisigRequiredSignatures,
          updatedAt: limits.updatedAt,
        },
      });
    } catch (error) {
      console.error('Treasury limits error:', error);
      res.status(500).json({ error: 'Failed to get limits' });
    }
  }
);

/**
 * PUT /v1/daos/:daoId/treasury/management/limits
 * Update treasury spending limits (admin only)
 * 
 * ⚠️ REQUIRES: treasuryAdminGuard
 * Accessible by: DAO admins/elders only
 */
router.put(
  '/limits',
  authenticate,
  treasuryAdminGuard,
  rateLimitPerUser('treasury-limits-update', 5, '1hour'),
  async (req: Request, res: Response) => {
    try {
      const { daoId } = req.params;
      const userId = (req as any).user?.id;
      if (!userId) {
        return res.status(401).json({ success: false, error: 'Authentication required' });
      }

      const body = req.body || {};
      const parseAmount = (value: unknown, field: string): number | null | undefined => {
        if (value === undefined) return undefined;
        if (value === null) return null;
        if (
          (typeof value !== 'number' && typeof value !== 'string') ||
          (typeof value === 'string' && !/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(value.trim()))
        ) {
          throw new TreasuryLimitValidationError(`${field} must be a non-negative USD amount`);
        }
        const parsed = Number(value);
        if (!Number.isFinite(parsed) || parsed < 0) {
          throw new TreasuryLimitValidationError(`${field} must be a non-negative USD amount`);
        }
        return parsed;
      };
      const resolveAmountAlias = (
        primary: unknown,
        alias: unknown,
        field: string,
      ): number | null | undefined => {
        const primaryValue = parseAmount(primary, field);
        const aliasValue = parseAmount(alias, field);
        if (
          primaryValue !== undefined &&
          aliasValue !== undefined &&
          primaryValue !== aliasValue
        ) {
          throw new TreasuryLimitValidationError(`${field} aliases must have the same value`);
        }
        return primaryValue === undefined ? aliasValue : primaryValue;
      };

      const dailyCapUSD = resolveAmountAlias(
        body.dailyCapUSD,
        body.dailyWithdrawalLimit,
        'dailyCapUSD',
      );
      const monthlyCapUSD = resolveAmountAlias(
        body.monthlyCapUSD,
        body.monthlyWithdrawalLimit,
        'monthlyCapUSD',
      );
      const singleTransferMaxUSD = resolveAmountAlias(
        body.singleTransferMaxUSD,
        body.perTransactionLimit,
        'singleTransferMaxUSD',
      );
      if (dailyCapUSD === null) {
        throw new TreasuryLimitValidationError('dailyCapUSD cannot be null');
      }
      const thresholdValues = [
        parseAmount(body.multisigThresholdUSD, 'multisigThresholdUSD'),
        parseAmount(body.multiSigThreshold, 'multiSigThreshold'),
        parseAmount(body.singleApprovalThreshold, 'singleApprovalThreshold'),
      ].filter((value): value is number => value !== undefined && value !== null);
      if (new Set(thresholdValues).size > 1) {
        throw new TreasuryLimitValidationError(
          'Multisig threshold aliases must have the same value',
        );
      }
      const multisigThreshold = thresholdValues[0];
      const {
        dailyCapPercentage,
        singleTransferMaxPercentage,
        multisigRequiredSignatures,
      } = body;

      if ([
        dailyCapUSD,
        monthlyCapUSD,
        singleTransferMaxUSD,
        multisigThreshold,
        dailyCapPercentage,
        singleTransferMaxPercentage,
        multisigRequiredSignatures,
      ].every((value) => value === undefined)) {
        return res.status(400).json({ success: false, error: 'At least one treasury limit must be provided' });
      }

      await TreasuryValidationService.updateTreasuryLimits(daoId, {
        dailyCapUSD,
        monthlyCapUSD,
        singleTransferMaxUSD,
        multisigThreshold,
        dailyCapPercentage,
        singleTransferMaxPercentage,
        multisigRequiredSignatures,
        updatedBy: userId,
        updatedAt: new Date(),
      });

      const limits = await TreasuryValidationService.getTreasuryLimits(daoId);
      const formatLimit = (value: number | null) => value === null ? null : value.toFixed(2);
      await logConsolidatedAuditEvent({
        dao_id: daoId,
        user_id: userId,
        action: 'treasury_limits_updated',
        severity: 'high',
        details: {
          dailyCapUSD: limits.dailyCapUSD,
          monthlyCapUSD: limits.monthlyCapUSD,
          singleTransferMaxUSD: limits.singleTransferMaxUSD,
          dailyCapPercentage: limits.dailyCapPercentage,
          singleTransferMaxPercentage: limits.singleTransferMaxPercentage,
          multisigThresholdUSD: limits.multisigThreshold,
          multisigRequiredSignatures: limits.multisigRequiredSignatures,
        },
      } as any);

      res.json({
        success: true,
        daoId,
        limits: {
          dailyCapPercentage: limits.dailyCapPercentage,
          dailyWithdrawalLimit: formatLimit(limits.dailyCapUSD),
          monthlyWithdrawalLimit: formatLimit(limits.monthlyCapUSD),
          singleTransferMaxPercentage: limits.singleTransferMaxPercentage,
          perTransactionLimit: formatLimit(limits.singleTransferMaxUSD),
          singleApprovalThreshold: formatLimit(limits.multisigThreshold),
          multiSigThreshold: formatLimit(limits.multisigThreshold),
          multisigThresholdUSD: formatLimit(limits.multisigThreshold),
          multisigRequiredSignatures: limits.multisigRequiredSignatures,
          updatedAt: limits.updatedAt,
        },
      });
    } catch (error) {
      console.error('Treasury limits update error:', error);
      if (error instanceof TreasuryLimitValidationError) {
        return res.status(400).json({ success: false, error: error.message });
      }
      res.status(500).json({ error: 'Failed to update limits' });
    }
  }
);

export default router;
