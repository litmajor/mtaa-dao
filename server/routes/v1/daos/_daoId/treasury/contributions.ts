import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import path from 'path';
import { createHash, randomUUID } from 'crypto';
import { and, count, desc, eq, sql } from 'drizzle-orm';
import Decimal from 'decimal.js';
import { db } from '../../../../../storage';
import {
  daoContributionApprovals,
  daoContributions,
  daoContributionTypes,
  daoMemberships,
  daos,
  paymentTransactions,
  paymentReceipts,
  stableInflowEvents,
  treasuryPositions,
  users,
  walletTransactions,
} from '@shared/schema';
import { authenticate } from '../../../../../auth';
import { rateLimitPerUser } from '../../../../../middleware/rateLimit';
import { paymentReceiptUpload } from '../../../../../middleware/paymentReceiptUpload';
import { logConsolidatedAuditEvent } from '../../../../../services/auditConsolidated';
import { paymentGatewayService } from '../../../../../services/paymentGatewayService';
import { MAX_B2C_AMOUNT_KES } from '../../../../../services/mpesaB2cPayoutService';
import { hasStableInflowRiskFlagsCleared } from '../../../../../types/stableInflow';

const router = express.Router({ mergeParams: true });
const adminRoles = new Set(['admin', 'elder', 'owner', 'founder']);

async function requireDaoAdmin(req: Request, res: Response, next: NextFunction) {
  const daoId = req.params.daoId;
  const userId = (req as any).user?.id as string | undefined;
  if (!userId) return res.status(401).json({ error: 'Authentication required' });

  try {
    const [membership] = await db
      .select({
        role: daoMemberships.role,
        status: daoMemberships.status,
        isBanned: daoMemberships.isBanned,
      })
      .from(daoMemberships)
      .where(and(eq(daoMemberships.daoId, daoId), eq(daoMemberships.userId, userId)))
      .limit(1);

    if (!membership || membership.status !== 'approved' || membership.isBanned ||
        !adminRoles.has((membership.role || '').toLowerCase())) {
      return res.status(403).json({ error: 'Only DAO admins, elders, or founders can perform this action' });
    }
    return next();
  } catch (error) {
    console.error('[Treasury contributions] Admin membership lookup failed:', error);
    return res.status(500).json({ error: 'Failed to verify DAO permissions' });
  }
}

async function requireDaoMember(req: Request, res: Response, next: NextFunction) {
  const userId = (req as any).user?.id as string | undefined;
  if (!userId) return res.status(401).json({ error: 'Authentication required' });

  try {
    const [membership] = await db
      .select({
        id: daoMemberships.id,
        status: daoMemberships.status,
        isBanned: daoMemberships.isBanned,
      })
      .from(daoMemberships)
      .where(and(eq(daoMemberships.daoId, req.params.daoId), eq(daoMemberships.userId, userId)))
      .limit(1);
    if (!membership || membership.status !== 'approved' || membership.isBanned) {
      return res.status(403).json({ error: 'Approved, active DAO membership required' });
    }
    return next();
  } catch (error) {
    console.error('[Treasury contributions] Membership lookup failed:', error);
    return res.status(500).json({ error: 'Failed to verify DAO membership' });
  }
}

router.use(authenticate, requireDaoMember);

function validAmount(value: unknown): value is string | number {
  return (
    (typeof value === 'string' || typeof value === 'number') &&
    /^\d{1,8}(?:\.\d{1,2})?$/.test(String(value)) &&
    Number(value) > 0
  );
}

function contributionFingerprint(payload: Record<string, unknown>): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function validIdempotencyKey(value: string): boolean {
  return /^[A-Za-z0-9._:-]{1,200}$/.test(value);
}

function contributionResponse(row: any) {
  const metadata = (row.metadata || {}) as Record<string, unknown>;
  return {
    id: row.id,
    daoId: row.daoId,
    typeId: row.contributionTypeId,
    amount: String(row.amount),
    currency: row.currency || 'KES',
    status: row.status,
    approvalStatus: row.approvalStatus,
    contributorId: row.contributorId,
    contributorName: [row.firstName, row.lastName].filter(Boolean).join(' ') || metadata.contributorName || undefined,
    contributorPhone: metadata.contributorPhone,
    description: row.description,
    method: metadata.method,
    mpesaRef: metadata.mpesaReceipt ?? metadata.mpesaCode,
    paymentReference: metadata.paymentReference,
    paymentStatus: metadata.paymentStatus,
    conversionEvidence: metadata.conversionEvidence,
    purpose: metadata.purpose,
    cycle: metadata.cycle,
    createdAt: row.createdAt,
    approvedAt: row.approvedAt,
  };
}

router.post(
  '/mpesa',
  rateLimitPerUser('treasury-contrib-mpesa', 5, '10min'),
  async (req: Request, res: Response) => {
    let contributionId: string | undefined;
    let paymentInitiated = false;
    try {
      const { daoId } = req.params;
      const userId = (req as any).user?.id as string | undefined;
      const { amount, memberId, description, purpose, cycle } = req.body || {};
      const idempotencyKey = String(req.headers['idempotency-key'] || '').trim();
      if (!userId) return res.status(401).json({ error: 'Authentication required' });
      if (!validIdempotencyKey(idempotencyKey)) {
        return res.status(400).json({ error: 'A valid Idempotency-Key header is required' });
      }
      if (!validAmount(amount) || !Number.isInteger(Number(amount))) {
        return res.status(400).json({ error: 'M-Pesa contributions must be a positive whole KES amount' });
      }

      const [dao] = await db.select().from(daos).where(eq(daos.id, daoId)).limit(1);
      if (!dao) return res.status(404).json({ error: 'DAO not found' });
      if (dao.daoType === 'merryGoRound' && dao.durationModel === 'rotation') {
        const fixedContribution = Number(dao.rotationContributionAmountKes);
        if (!Number.isSafeInteger(fixedContribution) || fixedContribution <= 0) {
          return res.status(409).json({ error: 'The merry-go-round fixed KES contribution is not configured' });
        }
        const [{ memberCount }] = await db.select({ memberCount: count() })
          .from(daoMemberships)
          .where(and(
            eq(daoMemberships.daoId, daoId),
            eq(daoMemberships.status, 'approved'),
            eq(daoMemberships.isBanned, false)
          ));
        const expectedPoolKes = fixedContribution * memberCount;
        if (!Number.isSafeInteger(expectedPoolKes)) {
          return res.status(409).json({ error: 'The expected rotation pool is outside the supported amount range' });
        }
        if (expectedPoolKes > MAX_B2C_AMOUNT_KES) {
          return res.status(409).json({
            error: `This rotation pool is above the app's KES ${MAX_B2C_AMOUNT_KES.toLocaleString()} B2C request ceiling. M-Pesa contributions are disabled for this cycle; use the direct stablecoin rotation rail.`,
            expectedPoolKes,
            recommendedRail: 'on_chain',
          });
        }
        if (Number(amount) !== fixedContribution) {
          return res.status(400).json({ error: `Each member must contribute exactly ${fixedContribution} KES` });
        }
        const expectedCycle = String((dao.currentRotationCycle || 0) + 1);
        if (typeof cycle !== 'string' || cycle !== expectedCycle) {
          return res.status(409).json({ error: `M-Pesa contribution is for rotation cycle ${expectedCycle}` });
        }
      }
      const contributorId = typeof memberId === 'string' && memberId ? memberId : userId;
      if (contributorId !== userId) {
        const [actorMembership] = await db
          .select({
            role: daoMemberships.role,
            status: daoMemberships.status,
            isBanned: daoMemberships.isBanned,
          })
          .from(daoMemberships)
          .where(and(eq(daoMemberships.daoId, daoId), eq(daoMemberships.userId, userId)))
          .limit(1);
        if (!actorMembership || actorMembership.status !== 'approved' || actorMembership.isBanned ||
            !adminRoles.has((actorMembership.role || '').toLowerCase())) {
          return res.status(403).json({ error: 'Only DAO admins can request payment for another member' });
        }
      }

      const [membership] = await db
        .select({
          userId: daoMemberships.userId,
          status: daoMemberships.status,
          isBanned: daoMemberships.isBanned,
        })
        .from(daoMemberships)
        .where(and(eq(daoMemberships.daoId, daoId), eq(daoMemberships.userId, contributorId)))
        .limit(1);
      if (!membership || membership.status !== 'approved' || membership.isBanned) {
        return res.status(400).json({ error: 'Contributor must have approved, active membership in this DAO' });
      }

      const [contributor] = await db
        .select({ id: users.id, phone: users.phone })
        .from(users)
        .where(eq(users.id, contributorId))
        .limit(1);
      if (!contributor?.phone) {
        return res.status(400).json({ error: 'Contributor must have a verified phone number for M-Pesa' });
      }

      const fingerprint = contributionFingerprint({
        actorId: userId,
        contributorId,
        amount: String(amount),
        currency: 'KES',
        description: typeof description === 'string' ? description.trim().slice(0, 500) : 'M-Pesa contribution',
        purpose: typeof purpose === 'string' ? purpose : null,
        cycle: typeof cycle === 'string' ? cycle : null,
      });
      const [existing] = await db.select().from(daoContributions).where(and(
        eq(daoContributions.daoId, daoId),
        eq(daoContributions.contributorId, contributorId),
        sql`lower(${daoContributions.metadata}->>'idempotencyKey') = lower(${idempotencyKey})`,
      )).limit(1);
      if (existing) {
        const metadata = (existing.metadata || {}) as Record<string, unknown>;
        if (metadata.idempotencyFingerprint !== fingerprint) {
          return res.status(409).json({ error: 'Idempotency key was already used for a different contribution request' });
        }
        if (metadata.paymentStatus === 'failed' || existing.status === 'rejected') {
          return res.status(409).json({
            error: 'The M-Pesa request for this idempotency key failed; use a new key to start another attempt',
            contributionId: existing.id,
          });
        }
        try {
          await logConsolidatedAuditEvent({
            actorId: userId,
            actionType: 'contribution_submitted',
            targetType: 'contribution',
            targetId: existing.id,
            severity: 'medium',
            metadata: { daoId, contributorId, amount: String(existing.amount), currency: 'KES', method: 'M-Pesa' },
          }, { required: true, idempotencyKey: `${daoId}:${contributorId}:${idempotencyKey}:submitted` });
        } catch {
          return res.status(503).json({
            error: 'M-Pesa contribution exists but audit persistence is unavailable',
            contributionId: existing.id,
            retrySafe: true,
          });
        }
        return res.status(202).json({
          success: true,
          daoId,
          contributionId: existing.id,
          reference: metadata.paymentReference,
          checkoutRequestId: metadata.checkoutRequestId,
          status: metadata.paymentStatus === 'confirmed' ? 'payment_confirmed' : 'awaiting_payment',
          idempotent: true,
        });
      }

      let [type] = await db
        .select()
        .from(daoContributionTypes)
        .where(and(eq(daoContributionTypes.daoId, daoId), eq(daoContributionTypes.isActive, true)))
        .limit(1);
      if (!type) {
        [type] = await db.insert(daoContributionTypes).values({
          daoId,
          name: 'Member Contribution',
          description: 'Member contribution to the DAO rotation fund',
          minimumAmount: '0',
          requiresApproval: true,
          approvalsNeeded: 1,
          isActive: true,
        }).returning();
      }

      const amountNumber = Number(amount);
      if (amountNumber < Number(type.minimumAmount || 0) ||
          (type.maximumAmount !== null && type.maximumAmount !== undefined && amountNumber > Number(type.maximumAmount))) {
        return res.status(400).json({ error: 'Amount is outside the contribution type limits' });
      }

      const [contribution] = await db.insert(daoContributions).values({
        daoId,
        contributorId,
        contributionTypeId: type.id,
        amount: String(amount),
        currency: 'KES',
        status: 'pending',
        approvalStatus: 'awaiting',
        requiredApprovals: Math.max(1, type.approvalsNeeded || 1),
        description: typeof description === 'string' ? description.trim().slice(0, 500) : 'M-Pesa contribution',
        metadata: {
          method: 'M-Pesa',
          paymentStatus: 'initiating',
          ...(typeof purpose === 'string' ? { purpose } : {}),
          ...(typeof cycle === 'string' ? { cycle } : {}),
          recordedBy: userId,
          idempotencyKey,
          idempotencyFingerprint: fingerprint,
        },
      }).returning();
      contributionId = contribution.id;

      const payment = await paymentGatewayService.initiateDeposit('mpesa', {
        userId: contributorId,
        amount: String(amount),
        currency: 'KES',
        method: 'mobile_money',
        idempotencyKey: `dao-contribution:${contribution.id}`,
        metadata: {
          phone: contributor.phone,
          purpose: 'dao_contribution',
          daoId,
          contributionId: contribution.id,
          description: `Contribution to DAO ${dao.name}`,
        },
      });

      if (!('status' in payment)) {
        const message = 'error' in payment
          ? String(payment.error.message)
          : 'M-Pesa payment could not be initiated';
        await db.update(daoContributions).set({
          status: 'rejected',
          rejectionReason: message.slice(0, 500),
          metadata: { ...(contribution.metadata as Record<string, unknown>), paymentStatus: 'failed', paymentError: message },
          updatedAt: new Date(),
        }).where(eq(daoContributions.id, contribution.id));
        return res.status(502).json({ error: message, contributionId: contribution.id });
      }
      if (!payment.success) {
        const message = payment.message || 'M-Pesa payment could not be initiated';
        await db.update(daoContributions).set({
          status: 'rejected',
          rejectionReason: message.slice(0, 500),
          metadata: { ...(contribution.metadata as Record<string, unknown>), paymentStatus: 'failed', paymentError: message },
          updatedAt: new Date(),
        }).where(eq(daoContributions.id, contribution.id));
        return res.status(502).json({ error: message, contributionId: contribution.id });
      }
      if (payment.status !== 'pending') {
        const message = payment.message || `M-Pesa request returned unexpected status: ${payment.status}`;
        await db.update(daoContributions).set({
          status: 'rejected',
          rejectionReason: message.slice(0, 500),
          metadata: { ...(contribution.metadata as Record<string, unknown>), paymentStatus: 'failed', paymentError: message },
          updatedAt: new Date(),
        }).where(eq(daoContributions.id, contribution.id));
        return res.status(502).json({ error: message, contributionId: contribution.id });
      }

      paymentInitiated = true;
      await db.transaction(async (tx) => {
        const [currentContribution] = await tx.select().from(daoContributions)
          .where(eq(daoContributions.id, contribution.id))
          .for('update')
          .limit(1);
        if (!currentContribution) throw new Error(`Contribution ${contribution.id} disappeared after payment initiation`);
        const currentMetadata = (currentContribution.metadata || {}) as Record<string, unknown>;
        await tx.update(daoContributions).set({
          metadata: {
            ...currentMetadata,
            ...(currentMetadata.paymentStatus === 'confirmed' ? {} : { paymentStatus: 'awaiting_callback' }),
            paymentReference: payment.reference,
            checkoutRequestId: payment.transactionId,
          },
          updatedAt: new Date(),
        }).where(eq(daoContributions.id, contribution.id));
      });

      try {
        await logConsolidatedAuditEvent({
          actorId: userId,
          actionType: 'contribution_submitted',
          targetType: 'contribution',
          targetId: contribution.id,
          severity: 'medium',
          metadata: { daoId, contributorId, amount: String(amount), currency: 'KES', method: 'M-Pesa' },
        }, { required: true, idempotencyKey: `${daoId}:${contributorId}:${idempotencyKey}:submitted` });
      } catch {
        return res.status(503).json({
          error: 'M-Pesa payment was initiated but audit persistence failed',
          daoId,
          contributionId: contribution.id,
          reference: payment.reference,
          checkoutRequestId: payment.transactionId,
          retrySafe: true,
        });
      }

      return res.status(202).json({
        success: true,
        daoId,
        contributionId: contribution.id,
        reference: payment.reference,
        checkoutRequestId: payment.transactionId,
        status: 'awaiting_payment',
        message: 'M-Pesa payment request sent. The contribution will appear for treasurer approval after Safaricom confirms payment.',
      });
    } catch (error) {
      console.error('[Treasury contributions] Failed to initiate M-Pesa contribution:', error);
      const databaseError = error as { code?: string; constraint?: string } | null;
      if (databaseError?.code === '23505' &&
          databaseError.constraint === 'dao_contributions_idempotency_key_unique') {
        return res.status(409).json({ error: 'This idempotency key has already been used for a contribution' });
      }
      if (contributionId && !paymentInitiated) {
        await db.update(daoContributions).set({
          status: 'rejected',
          rejectionReason: 'M-Pesa payment initiation failed',
          metadata: { method: 'M-Pesa', paymentStatus: 'failed' },
          updatedAt: new Date(),
        }).where(eq(daoContributions.id, contributionId));
      }
      if (paymentInitiated && contributionId) {
        return res.status(202).json({
          success: true,
          daoId: req.params.daoId,
          contributionId,
          status: 'awaiting_payment_confirmation',
          message: 'M-Pesa accepted the payment request. Contribution status will be reconciled by the Safaricom callback.',
        });
      }
      return res.status(500).json({ error: 'Failed to initiate M-Pesa contribution' });
    }
  }
);

router.get(
  '/types',
  rateLimitPerUser('treasury-contrib-types', 30, '1min'),
  async (req: Request, res: Response) => {
    try {
      const types = await db
        .select()
        .from(daoContributionTypes)
        .where(and(eq(daoContributionTypes.daoId, req.params.daoId), eq(daoContributionTypes.isActive, true)));
      return res.json({ success: true, daoId: req.params.daoId, types });
    } catch (error) {
      console.error('[Treasury contributions] Failed to list types:', error);
      return res.status(500).json({ error: 'Failed to get contribution types' });
    }
  }
);

router.post(
  '/types',
  requireDaoAdmin,
  rateLimitPerUser('treasury-contrib-types-create', 10, '10min'),
  async (req: Request, res: Response) => {
    try {
      const { daoId } = req.params;
      const userId = (req as any).user.id as string;
      const { name, description, minimumAmount, maximumAmount, requiresApproval } = req.body || {};
      if (typeof name !== 'string' || !name.trim()) {
        return res.status(400).json({ error: 'Type name required' });
      }
      if (minimumAmount !== undefined && !/^\d{1,16}(?:\.\d{1,2})?$/.test(String(minimumAmount))) {
        return res.status(400).json({ error: 'Minimum amount must be a non-negative amount with up to two decimals' });
      }
      if (maximumAmount !== undefined && maximumAmount !== null && !validAmount(maximumAmount)) {
        return res.status(400).json({ error: 'Maximum amount must be a positive amount with up to two decimals' });
      }

      const [type] = await db
        .insert(daoContributionTypes)
        .values({
          daoId,
          name: name.trim(),
          description: typeof description === 'string' ? description.trim() : null,
          minimumAmount: minimumAmount === undefined ? '0' : String(minimumAmount),
          maximumAmount: maximumAmount == null ? null : String(maximumAmount),
          requiresApproval: requiresApproval !== false,
          approvalsNeeded: 1,
          isActive: true,
        })
        .returning();

      await logConsolidatedAuditEvent({
        actorId: userId,
        actionType: 'contribution_type_created',
        targetType: 'dao',
        targetId: daoId,
        severity: 'medium',
        metadata: { name: type.name },
      });
      return res.status(201).json({ success: true, daoId, type });
    } catch (error) {
      console.error('[Treasury contributions] Failed to create type:', error);
      return res.status(500).json({ error: 'Failed to create contribution type' });
    }
  }
);

router.get(
  '/',
  rateLimitPerUser('treasury-contrib-list', 30, '1min'),
  async (req: Request, res: Response) => {
    try {
      const { daoId } = req.params;
      const limit = Math.min(Math.max(Number.parseInt(String(req.query.limit ?? '50'), 10) || 50, 1), 100);
      const offset = Math.max(Number.parseInt(String(req.query.offset ?? '0'), 10) || 0, 0);
      const status = req.query.status ? String(req.query.status) : undefined;
      const member = req.query.member ? String(req.query.member) : undefined;
      const userId = (req as any).user?.id as string | undefined;
      const conditions = [eq(daoContributions.daoId, daoId)];
      if (status) conditions.push(eq(daoContributions.status, status));
      if (member === 'me') {
        if (!userId) return res.status(401).json({ error: 'Authentication required' });
        conditions.push(eq(daoContributions.contributorId, userId));
      }
      const rows = await db
        .select({
          id: daoContributions.id,
          daoId: daoContributions.daoId,
          contributionTypeId: daoContributions.contributionTypeId,
          amount: daoContributions.amount,
          currency: daoContributions.currency,
          status: daoContributions.status,
          approvalStatus: daoContributions.approvalStatus,
          contributorId: daoContributions.contributorId,
          description: daoContributions.description,
          metadata: daoContributions.metadata,
          createdAt: daoContributions.createdAt,
          firstName: users.firstName,
          lastName: users.lastName,
          approvedAt: sql<Date | null>`(
            SELECT MAX(${daoContributionApprovals.approvedAt})
            FROM ${daoContributionApprovals}
            WHERE ${daoContributionApprovals.contributionId} = ${daoContributions.id}
              AND ${daoContributionApprovals.approved} = true
          )`,
        })
        .from(daoContributions)
        .leftJoin(users, eq(users.id, daoContributions.contributorId))
        .where(and(...conditions))
        .orderBy(desc(daoContributions.createdAt))
        .limit(limit)
        .offset(offset);

      const [count] = await db
        .select({ total: sql<number>`cast(count(*) as integer)` })
        .from(daoContributions)
        .where(and(...conditions));

      const summaryRows = await db
        .select({
          currency: daoContributions.currency,
          status: daoContributions.status,
          amount: sql<string>`coalesce(sum(${daoContributions.amount}), 0)::text`,
        })
        .from(daoContributions)
        .where(and(...conditions))
        .groupBy(daoContributions.currency, daoContributions.status);

      return res.json({
        success: true,
        daoId,
        contributions: rows.map(contributionResponse),
        pagination: { limit, offset, total: count?.total ?? 0 },
        summaryScopedTo: member === 'me' ? 'authenticated_member' : 'full_dao_ledger',
        summary: summaryRows.map((row) => ({
          currency: row.currency || 'UNKNOWN',
          status: row.status || 'unknown',
          amount: row.amount,
        })),
      });
    } catch (error) {
      console.error('[Treasury contributions] Failed to list contributions:', error);
      return res.status(500).json({ error: 'Failed to list contributions' });
    }
  }
);

router.get(
  '/export',
  rateLimitPerUser('treasury-contrib-export', 10, '10min'),
  async (req: Request, res: Response) => {
    try {
      const rows = await db
        .select({
          id: daoContributions.id,
          amount: daoContributions.amount,
          currency: daoContributions.currency,
          status: daoContributions.status,
          description: daoContributions.description,
          metadata: daoContributions.metadata,
          createdAt: daoContributions.createdAt,
          contributorId: daoContributions.contributorId,
          firstName: users.firstName,
          lastName: users.lastName,
        })
        .from(daoContributions)
        .leftJoin(users, eq(users.id, daoContributions.contributorId))
        .where(eq(daoContributions.daoId, req.params.daoId))
        .orderBy(desc(daoContributions.createdAt));

      const escape = (value: unknown) => `"${String(value ?? '').replace(/"/g, '""')}"`;
      const csv = [
        'Date,Contributor,Amount,Currency,Status,Method,Reference,Description',
        ...rows.map((row) => {
          const metadata = (row.metadata || {}) as Record<string, unknown>;
          return [
            row.createdAt?.toISOString(),
            [row.firstName, row.lastName].filter(Boolean).join(' ') || row.contributorId,
            row.amount,
            row.currency,
            row.status,
            metadata.method,
            metadata.mpesaCode,
            row.description,
          ].map(escape).join(',');
        }),
      ].join('\n');
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="dao-${req.params.daoId}-contributions.csv"`);
      return res.send(csv);
    } catch (error) {
      console.error('[Treasury contributions] Failed to export contributions:', error);
      return res.status(500).json({ error: 'Failed to export contributions' });
    }
  }
);

router.post(
  '/',
  rateLimitPerUser('treasury-contrib-submit', 20, '10min'),
  async (req: Request, res: Response) => {
    try {
      const { daoId } = req.params;
      const userId = (req as any).user?.id as string | undefined;
      const {
        amount,
        typeId,
        currency = 'KES',
        description,
        memberId,
        method,
        mpesaCode,
        purpose,
        cycle,
        contributorName,
        contributorPhone,
      } = req.body || {};
      const idempotencyKey = String(req.headers['idempotency-key'] || '').trim();
      if (!userId) return res.status(401).json({ error: 'Authentication required' });
      if (!validIdempotencyKey(idempotencyKey)) {
        return res.status(400).json({ error: 'A valid Idempotency-Key header is required' });
      }
      if (!validAmount(amount)) return res.status(400).json({ error: 'Amount must be positive and have at most two decimals' });
      if (typeof currency !== 'string' || !/^[A-Z]{3,8}$/.test(currency)) {
        return res.status(400).json({ error: 'Currency must be a valid uppercase currency code' });
      }
      if (description !== undefined && (typeof description !== 'string' || description.length > 500)) {
        return res.status(400).json({ error: 'Description must be 500 characters or fewer' });
      }
      if (contributorName !== undefined && (typeof contributorName !== 'string' || contributorName.length > 100)) {
        return res.status(400).json({ error: 'Contributor name must be 100 characters or fewer' });
      }
      if (contributorPhone !== undefined && (typeof contributorPhone !== 'string' || contributorPhone.length > 32)) {
        return res.status(400).json({ error: 'Contributor phone must be 32 characters or fewer' });
      }
      const [dao] = await db.select().from(daos).where(eq(daos.id, daoId)).limit(1);
      if (!dao) return res.status(404).json({ error: 'DAO not found' });
      if (dao.durationModel === 'rotation' && currency !== 'KES') {
        return res.status(400).json({ error: 'Rotation contributions must be recorded in KES' });
      }

      const contributorId = typeof memberId === 'string' && memberId ? memberId : userId;
      if (contributorId !== userId) {
        const [actorMembership] = await db
          .select({
            role: daoMemberships.role,
            status: daoMemberships.status,
            isBanned: daoMemberships.isBanned,
          })
          .from(daoMemberships)
          .where(and(eq(daoMemberships.daoId, daoId), eq(daoMemberships.userId, userId)))
          .limit(1);
        if (!actorMembership || actorMembership.status !== 'approved' || actorMembership.isBanned ||
            !adminRoles.has((actorMembership.role || '').toLowerCase())) {
          return res.status(403).json({ error: 'Only DAO admins can record a contribution for another member' });
        }
      }

      const [contributorMembership] = await db
        .select({
          userId: daoMemberships.userId,
          status: daoMemberships.status,
          isBanned: daoMemberships.isBanned,
        })
        .from(daoMemberships)
        .where(and(eq(daoMemberships.daoId, daoId), eq(daoMemberships.userId, contributorId)))
        .limit(1);
      if (!contributorMembership || contributorMembership.status !== 'approved' || contributorMembership.isBanned) {
        return res.status(400).json({ error: 'Contributor must have approved, active membership in this DAO' });
      }

      const fingerprint = contributionFingerprint({
        actorId: userId,
        contributorId,
        amount: String(amount),
        currency,
        typeId: typeId ? String(typeId) : null,
        description: typeof description === 'string' ? description.trim() : null,
        method: typeof method === 'string' ? method : null,
        mpesaCode: typeof mpesaCode === 'string' ? mpesaCode.trim().toUpperCase() : null,
        purpose: typeof purpose === 'string' ? purpose : null,
        cycle: typeof cycle === 'string' ? cycle : null,
        contributorName: typeof contributorName === 'string' ? contributorName.trim() : null,
        contributorPhone: typeof contributorPhone === 'string' ? contributorPhone.trim() : null,
      });
      const [existing] = await db.select().from(daoContributions).where(and(
        eq(daoContributions.daoId, daoId),
        eq(daoContributions.contributorId, contributorId),
        sql`lower(${daoContributions.metadata}->>'idempotencyKey') = lower(${idempotencyKey})`,
      )).limit(1);
      if (existing) {
        const metadata = (existing.metadata || {}) as Record<string, unknown>;
        if (metadata.idempotencyFingerprint !== fingerprint) {
          return res.status(409).json({ error: 'Idempotency key was already used for a different contribution request' });
        }
        try {
          await logConsolidatedAuditEvent({
            actorId: userId,
            actionType: 'contribution_submitted',
            targetType: 'contribution',
            targetId: existing.id,
            severity: 'medium',
            metadata: { daoId, contributorId: existing.contributorId, amount: String(existing.amount), currency: existing.currency },
          }, { required: true, idempotencyKey: `${daoId}:${contributorId}:${idempotencyKey}:submitted` });
        } catch {
          return res.status(503).json({
            error: 'Contribution record exists but audit persistence is unavailable',
            contributionId: existing.id,
            retrySafe: true,
          });
        }
        return res.status(201).json({
          success: true,
          daoId,
          contribution: contributionResponse(existing),
          idempotent: true,
        });
      }

      let [type] = typeId
        ? await db.select().from(daoContributionTypes).where(and(
            eq(daoContributionTypes.id, String(typeId)),
            eq(daoContributionTypes.daoId, daoId),
            eq(daoContributionTypes.isActive, true)
          )).limit(1)
        : await db.select().from(daoContributionTypes).where(and(
            eq(daoContributionTypes.daoId, daoId),
            eq(daoContributionTypes.isActive, true)
          )).limit(1);

      if (typeId && !type) return res.status(400).json({ error: 'Contribution type not found for this DAO' });
      if (!type) {
        [type] = await db.insert(daoContributionTypes).values({
          daoId,
          name: 'Member Contribution',
          description: 'Member contribution to the DAO rotation fund',
          minimumAmount: '0',
          requiresApproval: true,
          approvalsNeeded: 1,
          isActive: true,
        }).returning();
      }

      const amountNumber = Number(amount);
      if (amountNumber < Number(type.minimumAmount || 0) ||
          (type.maximumAmount !== null && type.maximumAmount !== undefined && amountNumber > Number(type.maximumAmount))) {
        return res.status(400).json({ error: 'Amount is outside the contribution type limits' });
      }

      const [contribution] = await db.insert(daoContributions).values({
        daoId,
        contributorId,
        contributionTypeId: type.id,
        amount: String(amount),
        currency,
        status: 'pending',
        approvalStatus: 'awaiting',
        requiredApprovals: Math.max(1, type.approvalsNeeded || 1),
        description: description?.trim() || null,
        metadata: {
          ...(typeof method === 'string' ? { method } : {}),
          ...(typeof mpesaCode === 'string' ? { mpesaCode: mpesaCode.trim().toUpperCase() } : {}),
          ...(typeof purpose === 'string' ? { purpose } : {}),
          ...(typeof cycle === 'string' ? { cycle } : {}),
          ...(typeof contributorName === 'string' ? { contributorName: contributorName.trim() } : {}),
          ...(typeof contributorPhone === 'string' ? { contributorPhone: contributorPhone.trim() } : {}),
          idempotencyKey,
          idempotencyFingerprint: fingerprint,
          recordedBy: userId,
        },
      }).returning();

      try {
        await logConsolidatedAuditEvent({
          actorId: userId,
          actionType: 'contribution_submitted',
          targetType: 'contribution',
          targetId: contribution.id,
          severity: 'medium',
          metadata: { daoId, contributorId, amount: String(amount), currency },
        }, { required: true, idempotencyKey: `${daoId}:${contributorId}:${idempotencyKey}:submitted` });
      } catch {
        return res.status(503).json({
          error: 'Contribution was recorded but audit persistence failed',
          contributionId: contribution.id,
          retrySafe: true,
        });
      }
      return res.status(201).json({ success: true, daoId, contribution: contributionResponse(contribution) });
    } catch (error) {
      console.error('[Treasury contributions] Failed to submit contribution:', error);
      const databaseError = error as { code?: string; constraint?: string } | null;
      if (databaseError?.code === '23505' &&
          databaseError.constraint === 'dao_contributions_mpesa_reference_unique') {
        return res.status(409).json({ error: 'This M-Pesa reference has already been recorded for this DAO' });
      }
      if (databaseError?.code === '23505' &&
          databaseError.constraint === 'dao_contributions_idempotency_key_unique') {
        return res.status(409).json({ error: 'This idempotency key has already been used for a contribution' });
      }
      return res.status(500).json({ error: 'Failed to submit contribution' });
    }
  }
);

router.get(
  '/:contributionId',
  rateLimitPerUser('treasury-contrib-get', 30, '1min'),
  async (req: Request, res: Response) => {
    try {
      const [row] = await db
        .select({
          id: daoContributions.id,
          daoId: daoContributions.daoId,
          contributionTypeId: daoContributions.contributionTypeId,
          amount: daoContributions.amount,
          currency: daoContributions.currency,
          status: daoContributions.status,
          approvalStatus: daoContributions.approvalStatus,
          contributorId: daoContributions.contributorId,
          description: daoContributions.description,
          metadata: daoContributions.metadata,
          createdAt: daoContributions.createdAt,
          firstName: users.firstName,
          lastName: users.lastName,
          approvedAt: sql<Date | null>`(
            SELECT MAX(${daoContributionApprovals.approvedAt})
            FROM ${daoContributionApprovals}
            WHERE ${daoContributionApprovals.contributionId} = ${daoContributions.id}
              AND ${daoContributionApprovals.approved} = true
          )`,
        })
        .from(daoContributions)
        .leftJoin(users, eq(users.id, daoContributions.contributorId))
        .where(and(eq(daoContributions.daoId, req.params.daoId), eq(daoContributions.id, req.params.contributionId)))
        .limit(1);
      if (!row) return res.status(404).json({ error: 'Contribution not found' });
      const userId = (req as any).user?.id as string | undefined;
      if (!userId) return res.status(401).json({ error: 'Authentication required' });
      if (row.contributorId !== userId) {
        const [membership] = await db
          .select({ role: daoMemberships.role })
          .from(daoMemberships)
          .where(and(
            eq(daoMemberships.daoId, req.params.daoId),
            eq(daoMemberships.userId, userId),
            eq(daoMemberships.status, 'approved'),
            eq(daoMemberships.isBanned, false),
          ))
          .limit(1);
        if (!membership || !adminRoles.has((membership.role || '').toLowerCase())) {
          return res.status(403).json({ error: 'This contribution record is private to its member and DAO administrators' });
        }
      }

      const [treasuryCredit] = await db
        .select({
          id: walletTransactions.id,
          stableInflowEventId: walletTransactions.stableInflowEventId,
          amount: walletTransactions.amount,
          currency: walletTransactions.currency,
          status: walletTransactions.status,
          createdAt: walletTransactions.createdAt,
          metadata: walletTransactions.metadata,
        })
        .from(walletTransactions)
        .where(sql`${walletTransactions.metadata}->>'contributionId' = ${row.id}`)
        .limit(1);

      const metadata = (row.metadata || {}) as Record<string, unknown>;
      const evidence = metadata.conversionEvidence as Record<string, unknown> | undefined;
      const inflowEventId = treasuryCredit?.stableInflowEventId || evidence?.stableInflowEventId;
      let inflow: {
        id: string;
        status: string | null;
        confirmationState: string | null;
        txHash: string | null;
        tokenSymbol: string | null;
      } | undefined;
      if (typeof inflowEventId === 'string') {
        const [matchedInflow] = await db
          .select({
            id: stableInflowEvents.id,
            status: stableInflowEvents.status,
            confirmationState: stableInflowEvents.confirmationState,
            txHash: stableInflowEvents.txHash,
            tokenSymbol: stableInflowEvents.tokenSymbol,
          })
          .from(stableInflowEvents)
          .where(eq(stableInflowEvents.id, inflowEventId))
          .limit(1);
        if (matchedInflow) inflow = matchedInflow;
      }

      const reconciliationStatus = treasuryCredit
        ? 'treasury_reconciled'
        : metadata.settlementStatus === 'settled' || evidence
          ? 'reconciliation_evidence_incomplete'
          : row.status === 'approved' || row.status === 'completed'
            ? 'awaiting_treasury_reconciliation'
            : 'not_applicable';

      return res.json({
        success: true,
        daoId: req.params.daoId,
        contribution: {
          ...contributionResponse(row),
          reconciliation: {
            status: reconciliationStatus,
            walletTransactionId: treasuryCredit?.id,
            walletTransactionAmount: treasuryCredit?.amount,
            walletTransactionCurrency: treasuryCredit?.currency,
            walletTransactionStatus: treasuryCredit?.status,
            inflowEventId: inflow?.id,
            inflowStatus: inflow?.status,
            inflowConfirmationState: inflow?.confirmationState,
            inflowTxHash: inflow?.txHash,
            inflowTokenSymbol: inflow?.tokenSymbol,
            evidence: evidence || null,
          },
        },
      });
    } catch (error) {
      console.error('[Treasury contributions] Failed to get contribution:', error);
      return res.status(500).json({ error: 'Failed to get contribution' });
    }
  }
);

router.post(
  '/:contributionId/receipt',
  paymentReceiptUpload.single('receipt'),
  async (req: Request, res: Response) => {
    try {
      const { daoId, contributionId } = req.params;
      const userId = (req as any).user?.id as string | undefined;
      if (!req.file) return res.status(400).json({ error: 'Receipt file is required' });

      const [contribution] = await db
        .select()
        .from(daoContributions)
        .where(and(eq(daoContributions.id, contributionId), eq(daoContributions.daoId, daoId)))
        .limit(1);
      if (!contribution) return res.status(404).json({ error: 'Contribution not found' });
      if (contribution.contributorId !== userId) {
        const [membership] = await db
          .select({ role: daoMemberships.role })
          .from(daoMemberships)
          .where(and(eq(daoMemberships.daoId, daoId), eq(daoMemberships.userId, userId || '')))
          .limit(1);
        if (!membership || !adminRoles.has((membership.role || '').toLowerCase())) {
          return res.status(403).json({ error: 'Only the contributor or a DAO admin can attach a receipt' });
        }
      }

      const filePath = path.join('attached_assets', 'payment-receipts', req.file.filename);
      const pdfUrl = `/${filePath.replace(/\\/g, '/')}`;
      const [receipt] = await db.insert(paymentReceipts).values({
        receiptNumber: randomUUID(),
        pdfUrl,
        metadata: { daoId, contributionId, uploadedBy: userId },
      }).returning({ id: paymentReceipts.id });
      await db.update(daoContributions).set({
        metadata: {
          ...((contribution.metadata || {}) as Record<string, unknown>),
          receiptUrl: pdfUrl,
          receiptId: receipt.id,
        },
        updatedAt: new Date(),
      }).where(eq(daoContributions.id, contributionId));

      return res.status(201).json({ success: true, receiptId: receipt.id, pdfUrl });
    } catch (error) {
      console.error('[Treasury contributions] Failed to attach receipt:', error);
      return res.status(500).json({ error: 'Failed to attach receipt' });
    }
  }
);

router.post(
  '/:contributionId/approve',
  requireDaoAdmin,
  rateLimitPerUser('treasury-contrib-approve', 20, '10min'),
  async (req: Request, res: Response) => {
    try {
      const { daoId, contributionId } = req.params;
      const userId = (req as any).user.id as string;
      const { approved, comment } = req.body || {};
      if (typeof approved !== 'boolean') return res.status(400).json({ error: '`approved` must be a boolean' });
      if (comment !== undefined && (typeof comment !== 'string' || comment.length > 500)) {
        return res.status(400).json({ error: 'Comment must be 500 characters or fewer' });
      }

      const result = await db.transaction(async (tx) => {
        const [contribution] = await tx.select().from(daoContributions)
          .where(and(eq(daoContributions.id, contributionId), eq(daoContributions.daoId, daoId)))
          .for('update')
          .limit(1);
        if (!contribution) return { error: 'not_found' as const };
        const metadata = (contribution.metadata || {}) as Record<string, unknown>;
        const [priorApproval] = await tx.select().from(daoContributionApprovals)
          .where(and(
            eq(daoContributionApprovals.contributionId, contributionId),
            eq(daoContributionApprovals.approverId, userId)
          ))
          .limit(1);
        if (priorApproval) {
          if (priorApproval.approved !== approved) return { error: 'already_reviewed' as const };
          return {
            status: contribution.status,
            approvalsCount: contribution.approvalsCount || 0,
            requiredApprovals: contribution.requiredApprovals,
            alreadyReviewed: true,
            approvedAt: priorApproval.approvedAt,
          };
        }
        if (contribution.status !== 'pending') return { error: 'not_pending' as const };
        if (contribution.currency?.toUpperCase() === 'KES' &&
            metadata.method === 'M-Pesa' &&
            (metadata.paymentStatus !== 'confirmed' ||
             typeof metadata.mpesaReceipt !== 'string' ||
             !metadata.mpesaReceipt.trim() ||
             Number(metadata.mpesaPaidAmount) !== Number(contribution.amount))) {
          return { error: 'payment_unconfirmed' as const };
        }
        if (contribution.contributorId === userId) return { error: 'self_approval' as const };
        if (contribution.currency?.toUpperCase() === 'KES' && metadata.recordedBy === userId) {
          return { error: 'recorder_approval' as const };
        }

        await tx.insert(daoContributionApprovals).values({
          daoId,
          contributionId,
          approverId: userId,
          approved,
          comment: comment?.trim() || null,
          approvedAt: new Date(),
        });

        const [type] = await tx.select({ approvalsNeeded: daoContributionTypes.approvalsNeeded })
          .from(daoContributionTypes)
          .where(eq(daoContributionTypes.id, contribution.contributionTypeId))
          .limit(1);
        const verifiedMpesaPayment = contribution.currency?.toUpperCase() === 'KES' &&
          metadata.paymentStatus === 'confirmed' &&
          typeof metadata.mpesaReceipt === 'string' &&
          metadata.mpesaReceipt.trim().length > 0;
        const configuredApprovals = Math.max(1, type?.approvalsNeeded || contribution.requiredApprovals || 1);
        const needed = contribution.currency?.toUpperCase() === 'KES' && !verifiedMpesaPayment
          ? Math.max(2, configuredApprovals)
          : configuredApprovals;
        const approvals = await tx.select({ approved: daoContributionApprovals.approved })
          .from(daoContributionApprovals)
          .where(eq(daoContributionApprovals.contributionId, contributionId));
        const approvedCount = approvals.filter((approval) => approval.approved).length;
        const newStatus = !approved ? 'rejected' : approvedCount >= needed ? 'approved' : 'pending';

        const [updatedContribution] = await tx.update(daoContributions).set({
          status: newStatus,
          approvalStatus: newStatus === 'rejected' ? 'rejected' : newStatus === 'approved' ? 'unanimousApproval' : 'awaiting',
          approvalsCount: approvedCount,
          requiredApprovals: needed,
          rejectionReason: newStatus === 'rejected' ? comment?.trim() || null : null,
          completedAt: null,
          updatedAt: new Date(),
        }).where(and(
          eq(daoContributions.id, contributionId),
          eq(daoContributions.status, 'pending')
        )).returning({ id: daoContributions.id });
        if (!updatedContribution) return { error: 'not_pending' as const };

        return {
          status: newStatus,
          approvalsCount: approvedCount,
          requiredApprovals: needed,
          contributorId: contribution.contributorId,
          amount: contribution.amount,
          currency: contribution.currency,
        };
      });

      if ('error' in result) {
        if (result.error === 'not_found') return res.status(404).json({ error: 'Contribution not found' });
        if (result.error === 'already_reviewed') return res.status(409).json({ error: 'You have already reviewed this contribution' });
        if (result.error === 'self_approval') return res.status(403).json({ error: 'Contributors cannot approve their own contributions' });
        if (result.error === 'recorder_approval') return res.status(403).json({ error: 'The member who recorded a KES contribution cannot approve it' });
        if (result.error === 'payment_unconfirmed') return res.status(409).json({ error: 'M-Pesa receipt confirmation is required before DAO contribution approval' });
        return res.status(409).json({ error: 'Contribution is no longer pending' });
      }

      try {
        await logConsolidatedAuditEvent({
          actorId: userId,
          actionType: 'contribution_approved',
          targetType: 'contribution',
          targetId: contributionId,
          severity: 'critical',
          metadata: { daoId, approved, comment, ...result },
        }, {
          required: true,
          idempotencyKey: `${daoId}:${contributionId}:${userId}:approval:${approved}`,
        });
      } catch {
        return res.status(503).json({
          error: 'Contribution approval was recorded but audit persistence failed',
          contributionId,
          retrySafe: true,
        });
      }

      if (result.status === 'approved' && 'contributorId' in result && result.contributorId) {
        const contributorId = result.contributorId;
        const numericAmount = Number(result.amount) || 0;
        Promise.allSettled([
          import('../../../../../reputationService').then(({ ReputationService }) =>
            ReputationService.awardContributionPoints(contributorId, numericAmount, daoId)
          ),
          import('../../../../../services/activity-service').then(({ ActivityService, ActivityType }) =>
            ActivityService.awardPoints(
              contributorId,
              daoId,
              ActivityType.TASK,
              `Approved contribution of ${result.amount} ${result.currency || 'KES'}`,
              undefined,
              { contributionId, amount: result.amount, currency: result.currency }
            )
          ),
          db.execute(sql`
            UPDATE referrals
            SET "isActive" = true
            WHERE "referredUserId" = ${contributorId} AND "isActive" = false
          `),
        ]).then((results) => {
          for (const r of results) {
            if (r.status === 'rejected') {
              console.error('[Treasury contributions] Non-blocking reputation/referral award failed:', r.reason);
            }
          }
        });
      }

      return res.json({
        success: true,
        daoId,
        contributionId,
        approval: {
          ...result,
          approvedAt: new Date().toISOString(),
          approvedBy: userId,
          comment,
        },
      });
    } catch (error) {
      console.error('[Treasury contributions] Failed to approve contribution:', error);
      const databaseError = error as { code?: string; constraint?: string } | null;
      if (databaseError?.code === '23505' &&
          databaseError.constraint === 'dao_contribution_approvals_one_per_approver') {
        return res.status(409).json({ error: 'You have already reviewed this contribution' });
      }
      return res.status(500).json({ error: 'Failed to approve contribution' });
    }
  }
);

router.post(
  '/:contributionId/settle',
  requireDaoAdmin,
  rateLimitPerUser('treasury-contrib-settle', 10, '10min'),
  async (req: Request, res: Response) => {
    try {
      const { daoId, contributionId } = req.params;
      const userId = (req as any).user.id as string;
      const stableInflowEventId = req.body?.stableInflowEventId;
      if (typeof stableInflowEventId !== 'string' ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(stableInflowEventId)) {
        return res.status(400).json({ error: '`stableInflowEventId` must be a valid UUID for an indexed on-chain inflow' });
      }

      const settlement = await db.transaction(async (tx) => {
        const [contribution] = await tx.select().from(daoContributions)
          .where(and(eq(daoContributions.id, contributionId), eq(daoContributions.daoId, daoId)))
          .for('update')
          .limit(1);
        if (!contribution) return { error: 'not_found' as const };

        const contributionMetadata = (contribution.metadata || {}) as Record<string, unknown>;
        if (contribution.status === 'completed') {
          const priorEvidence = contributionMetadata.conversionEvidence as Record<string, unknown> | undefined;
          if (priorEvidence?.stableInflowEventId === stableInflowEventId) {
            return {
              status: 'completed' as const,
              alreadySettled: true,
              walletTransactionId: contributionMetadata.treasuryCreditTransactionId,
              conversionEvidence: priorEvidence,
            };
          }
          return { error: 'already_settled' as const };
        }
        if (contribution.status !== 'approved') return { error: 'not_approved' as const };

        const isKesContribution = contribution.currency?.toUpperCase() === 'KES';
        let paymentReference: string | undefined;
        let mpesaReceipt: string | undefined;
        const conversionProvider = typeof req.body?.conversionProvider === 'string'
          ? req.body.conversionProvider.trim()
          : '';
        const conversionReference = typeof req.body?.conversionReference === 'string'
          ? req.body.conversionReference.trim()
          : '';
        if (isKesContribution) {
          if (!conversionProvider || conversionProvider.length > 100 ||
              !conversionReference || conversionReference.length > 200) {
            return { error: 'conversion_evidence_missing' as const };
          }
          paymentReference = typeof contributionMetadata.paymentReference === 'string'
            ? contributionMetadata.paymentReference
            : undefined;
          mpesaReceipt = typeof contributionMetadata.mpesaReceipt === 'string'
            ? contributionMetadata.mpesaReceipt.trim()
            : undefined;
          if (contributionMetadata.paymentStatus !== 'confirmed' || !paymentReference || !mpesaReceipt ||
              Number(contributionMetadata.mpesaPaidAmount) !== Number(contribution.amount)) {
            return { error: 'mpesa_unconfirmed' as const };
          }

          const [payment] = await tx.select().from(paymentTransactions)
            .where(and(
              eq(paymentTransactions.reference, paymentReference),
              eq(paymentTransactions.userId, contribution.contributorId),
              eq(paymentTransactions.provider, 'mpesa'),
              eq(paymentTransactions.status, 'completed'),
              eq(paymentTransactions.currency, 'KES'),
            ))
            .for('update')
            .limit(1);
          const paymentMetadata = (payment?.metadata || {}) as Record<string, unknown>;
          if (!payment || !new Decimal(payment.amount).eq(contribution.amount.toString()) ||
              payment.providerReference !== mpesaReceipt ||
              paymentMetadata.mpesaReceipt !== mpesaReceipt ||
              Number(paymentMetadata.mpesaPaidAmount) !== Number(contribution.amount) ||
              paymentMetadata.contributionId !== contributionId ||
              paymentMetadata.daoId !== daoId) {
            return { error: 'mpesa_unconfirmed' as const };
          }
        }

        const [inflow] = await tx.select().from(stableInflowEvents)
          .where(eq(stableInflowEvents.id, stableInflowEventId))
          .for('update')
          .limit(1);
        if (!inflow || inflow.tokenSymbol.toLowerCase() !== 'cusd' ||
            inflow.status !== 'received' || inflow.confirmationState !== 'confirmed' ||
            !hasStableInflowRiskFlagsCleared(inflow.riskFlags)) {
          return { error: 'inflow_unverified' as const };
        }

        const [daoVaultPosition] = await tx.select({ id: treasuryPositions.id })
          .from(treasuryPositions)
          .where(and(
            eq(treasuryPositions.daoId, daoId),
            eq(treasuryPositions.chainId, inflow.chainId),
            sql`lower(${treasuryPositions.contractAddress}) = lower(${inflow.tokenAddress})`,
            sql`lower(${treasuryPositions.holderAddress}) = lower(${inflow.toAddress})`,
          ))
          .limit(1);
        if (!daoVaultPosition) return { error: 'not_dao_vault_inflow' as const };

        const existingCredit = await tx.select({ id: walletTransactions.id, metadata: walletTransactions.metadata })
          .from(walletTransactions)
          .where(eq(walletTransactions.stableInflowEventId, inflow.id))
          .limit(1);
        if (existingCredit.length) {
          const existingMetadata = (existingCredit[0].metadata || {}) as Record<string, unknown>;
          return existingMetadata.contributionId === contributionId
            ? {
              status: 'completed' as const,
              alreadySettled: true,
              walletTransactionId: existingCredit[0].id,
              conversionEvidence: existingMetadata.conversionEvidence,
            }
            : { error: 'inflow_already_linked' as const };
        }

        const convertedAmount = new Decimal(inflow.normalizedTokenAmount);
        if (!convertedAmount.isFinite() || convertedAmount.lte(0)) return { error: 'inflow_unverified' as const };
        if (!isKesContribution && !convertedAmount.eq(contribution.amount.toString())) {
          return { error: 'amount_mismatch' as const };
        }

        const conversionEvidence = {
          kind: isKesContribution ? 'kes_to_cusd_onchain_settlement' : 'onchain_cusd_settlement',
          ...(paymentReference ? { paymentReference } : {}),
          ...(mpesaReceipt ? { mpesaReceipt } : {}),
          ...(isKesContribution ? {
            sourceAmount: contribution.amount.toString(),
            sourceCurrency: 'KES',
            conversionRate: convertedAmount.div(contribution.amount.toString()).toString(),
            conversionProvider,
            conversionReference,
            conversionReferenceVerification: 'operator_recorded',
          } : {}),
          destinationAmount: convertedAmount.toString(),
          destinationCurrency: 'cUSD',
          stableInflowEventId: inflow.id,
          chainId: inflow.chainId,
          tokenAddress: inflow.tokenAddress,
          txHash: inflow.txHash,
          logIndex: inflow.logIndex,
          fromAddress: inflow.fromAddress,
          toAddress: inflow.toAddress,
          confirmedAt: new Date().toISOString(),
          confirmedBy: userId,
        };
        const now = new Date();
        const [credit] = await tx.insert(walletTransactions).values({
          daoId,
          fromUserId: contribution.contributorId,
          walletAddress: inflow.toAddress,
          amount: convertedAmount.toString(),
          currency: 'cUSD',
          type: 'contribution',
          status: 'completed',
          transactionHash: inflow.txHash,
          stableInflowEventId: inflow.id,
          stableUnitsMicroUsd: inflow.stableUnitsMicroUsd,
          chainId: inflow.chainId,
          tokenAddress: inflow.tokenAddress,
          description: `Settled contribution: ${contribution.description || 'DAO contribution'}`,
          metadata: { contributionId, conversionEvidence },
          createdAt: now,
          updatedAt: now,
        }).returning({ id: walletTransactions.id });
        if (!credit) throw new Error('Failed to create evidence-linked treasury credit');

        const [updatedContribution] = await tx.update(daoContributions).set({
          status: 'completed',
          completedAt: now,
          metadata: {
            ...contributionMetadata,
            settlementStatus: 'settled',
            treasuryCreditTransactionId: credit.id,
            conversionEvidence,
          },
          updatedAt: now,
        }).where(and(
          eq(daoContributions.id, contributionId),
          eq(daoContributions.status, 'approved'),
        )).returning({ id: daoContributions.id });
        if (!updatedContribution) throw new Error(`Contribution ${contributionId} changed during settlement`);

        const [creditedInflow] = await tx.update(stableInflowEvents).set({
          status: 'credited',
          metadata: sql`coalesce(${stableInflowEvents.metadata}, '{}'::jsonb) || ${JSON.stringify({
            daoId,
            contributionId,
            walletTransactionId: credit.id,
            settlementEvidence: conversionEvidence,
          })}::jsonb`,
          updatedAt: now,
        }).where(and(
          eq(stableInflowEvents.id, inflow.id),
          eq(stableInflowEvents.status, 'received'),
          eq(stableInflowEvents.confirmationState, 'confirmed'),
        )).returning({ id: stableInflowEvents.id });
        if (!creditedInflow) throw new Error(`Stable inflow ${inflow.id} changed during settlement`);

        return { status: 'completed' as const, alreadySettled: false, walletTransactionId: credit.id, conversionEvidence };
      });

      if ('error' in settlement) {
        if (settlement.error === 'not_found') return res.status(404).json({ error: 'Contribution not found' });
        if (settlement.error === 'not_approved') return res.status(409).json({ error: 'Contribution must be approved before settlement' });
        if (settlement.error === 'mpesa_unconfirmed') return res.status(409).json({ error: 'A matching confirmed M-Pesa payment receipt is required before conversion settlement' });
        if (settlement.error === 'conversion_evidence_missing') {
          return res.status(400).json({ error: 'KES conversion settlement requires conversionProvider and conversionReference' });
        }
        if (settlement.error === 'inflow_unverified') return res.status(409).json({ error: 'A confirmed, risk-cleared indexed cUSD inflow is required' });
        if (settlement.error === 'not_dao_vault_inflow') return res.status(409).json({ error: 'The indexed cUSD inflow recipient is not a configured vault position for this DAO' });
        if (settlement.error === 'amount_mismatch') return res.status(409).json({ error: 'The indexed cUSD amount does not match the approved cUSD contribution' });
        if (settlement.error === 'inflow_already_linked') return res.status(409).json({ error: 'The indexed cUSD inflow is already linked to another treasury credit' });
        return res.status(409).json({ error: 'Contribution is already settled with different evidence' });
      }

      try {
        await logConsolidatedAuditEvent({
          actorId: userId,
          actionType: 'contribution_settled',
          targetType: 'contribution',
          targetId: contributionId,
          severity: 'critical',
          metadata: { daoId, ...settlement },
        }, { required: true, idempotencyKey: `${daoId}:${contributionId}:settled` });
      } catch {
        return res.status(503).json({
          error: 'Contribution settlement was recorded but audit persistence failed',
          contributionId,
          retrySafe: true,
        });
      }
      return res.json({ success: true, daoId, contributionId, settlement });
    } catch (error) {
      console.error('[Treasury contributions] Failed to settle contribution:', error);
      const databaseError = error as { code?: string; constraint?: string } | null;
      if (databaseError?.code === '23505' &&
          databaseError.constraint === 'wallet_transactions_stable_inflow_event_uq') {
        return res.status(409).json({ error: 'The indexed cUSD inflow has already been credited' });
      }
      return res.status(500).json({ error: 'Failed to settle contribution' });
    }
  }
);

export default router;
