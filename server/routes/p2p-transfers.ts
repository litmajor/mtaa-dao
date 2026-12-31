
import express from 'express';
import type { Request } from 'express';
import { z } from 'zod';
import { db } from '../storage';
import { p2pTransfers } from '../../shared/p2pTransferSchema';
import { users } from '../../shared/schema';
import { accounts } from '../../shared/accountSchema';
import { eq, or, and, desc, ilike, ne, inArray, isNull, sql } from 'drizzle-orm';
import { isAuthenticated } from '../auth';
import { createRateLimiter } from '../middleware/rateLimiting';
import { p2pTransferService, P2PTransferError } from '../services/p2pTransferService';
import bcrypt from 'bcryptjs';

const router = express.Router();
const usdPeggedCurrencies = ['USD', 'CUSD', 'USDC', 'USDT', 'DAI'];

// Validation schemas
const transferSchema = z.object({
  receiverId: z.string().min(1).max(255),
  amountToken: z.number().finite().min(0.01).max(9999999999).refine(
    (amount) => Math.abs(amount * 100 - Math.round(amount * 100)) < 1e-8,
    'Token amount must have at most 2 decimal places',
  ),
  currency: z.string().trim().min(1).max(16)
    .refine((currency) => usdPeggedCurrencies.includes(currency.toUpperCase()), 'P2P transfers require a USD-denominated stablecoin')
    .default('cUSD'),
  reference: z.string().max(140).optional(),
  idempotencyKey: z.string().uuid('Idempotency key must be a valid UUID'), // Required for idempotency
  pin: z.string().regex(/^(?:\d{4}|\d{6})$/).optional(),
});

const transferPinLimiter = createRateLimiter({
  windowMs: 60 * 60 * 1000,
  maxRequests: 10,
  keyGenerator: (req: Request) => `p2p-pin:${req.user?.id || req.ip}`,
});

/**
 * POST /api/p2p-transfers/send
 * Initiate a P2P transfer with KYC limit checking and balance debit/credit
 * Auth: Requires upstream isAuthenticated middleware (req.user.id must be set)
 */
router.get('/requirements', isAuthenticated, async (req: Request, res: express.Response) => {
  if (!req.user?.id) return res.status(401).json({ success: false, error: 'Unauthorized' });
  const userId = req.user.id;
  try {
    const [user] = await db
      .select({
        pinEnabledForTransfers: users.pinEnabledForTransfers,
        appPin: users.appPin,
      })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    if (!user) return res.status(404).json({ success: false, error: 'User not found' });

    const walletAccounts = await db
      .select({
        currency: accounts.currency,
        balance: accounts.balance,
        locked: accounts.locked,
      })
      .from(accounts)
      .where(and(
        eq(accounts.userId, req.user.id),
        eq(accounts.accountType, 'wallet'),
        isNull(accounts.daoId),
        eq(accounts.status, 'active'),
        eq(accounts.isBlocked, false),
        inArray(sql`UPPER(${accounts.currency})`, usdPeggedCurrencies),
      ));
    return res.json({
      success: true,
      data: {
        pinRequired: user.pinEnabledForTransfers !== false,
        pinConfigured: Boolean(user.appPin),
        wallets: walletAccounts.map((account) => ({
          currency: account.currency,
          availableBalance: Math.max(0, Number(account.balance) - Number(account.locked || '0')),
        })),
      },
    });
  } catch (error) {
    console.error('P2P requirements error:', error);
    return res.status(500).json({ success: false, error: 'Failed to load transfer requirements' });
  }
});

router.get('/recipients', isAuthenticated, async (req: Request, res: express.Response) => {
  if (!req.user?.id) return res.status(401).json({ success: false, error: 'Unauthorized' });
  const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (query.length < 2) return res.json({ success: true, data: [] });

  try {
    const recipients = await db
      .select({ id: users.id, username: users.username, name: users.name })
      .from(users)
      .where(and(ne(users.id, req.user.id), ilike(users.username, `%${query}%`)))
      .limit(10);
    return res.json({ success: true, data: recipients });
  } catch (error) {
    console.error('P2P recipient search error:', error);
    return res.status(500).json({ success: false, error: 'Failed to search recipients' });
  }
});

router.post('/send', isAuthenticated, transferPinLimiter, async (req: Request, res: express.Response) => {
  try {
    if (!req.user?.id) {
      return res.status(401).json({ success: false, error: 'Unauthorized' });
    }

    const senderId = req.user.id;
    const validated = transferSchema.parse(req.body);
    const [sender] = await db
      .select({
        pinEnabledForTransfers: users.pinEnabledForTransfers,
        appPin: users.appPin,
      })
      .from(users)
      .where(eq(users.id, senderId))
      .limit(1);
    if (!sender) return res.status(401).json({ success: false, error: 'Unauthorized' });

    if (sender.pinEnabledForTransfers !== false) {
      if (!sender.appPin) {
        return res.status(409).json({
          success: false,
          error: { message: 'Set up an application PIN before sending transfers', code: 'PIN_NOT_CONFIGURED' },
          code: 'PIN_NOT_CONFIGURED',
        });
      }
      if (!validated.pin || !(await bcrypt.compare(validated.pin, sender.appPin))) {
        return res.status(401).json({
          success: false,
          error: { message: 'Application PIN is incorrect', code: 'PIN_INVALID' },
          code: 'PIN_INVALID',
        });
      }
    }

    const result = await p2pTransferService.send(senderId, validated);
    return res.json({
      success: true,
      data: {
        transferId: result.transfer.transferId,
        amount: result.amount,
        amountUSD: result.amountUSD,
        currency: result.transfer.currency,
        amountKES: result.amountKES,
        receiver: result.receiver,
        status: result.transfer.status,
        isDuplicate: result.isDuplicate,
        kycInfo: result.kycInfo,
      },
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({
        success: false,
        error: { message: 'Invalid transfer details', code: 'VALIDATION_ERROR' },
        code: 'VALIDATION_ERROR',
        issues: error.issues,
      });
    }
    if (error instanceof P2PTransferError) {
      return res.status(error.statusCode).json({
        success: false,
        error: { message: error.message, code: error.code },
        code: error.code,
        ...(error.data ? { data: error.data } : {}),
      });
    }
    console.error('P2P transfer error:', error);
    return res.status(500).json({
      success: false,
      error: { message: 'P2P transfer failed', code: 'TRANSFER_FAILED' },
      code: 'TRANSFER_FAILED',
    });
  }
});

/**
 * GET /api/p2p-transfers/history
 * Get user's P2P transfer history (sent and received)
 * Auth: Requires upstream isAuthenticated middleware
 */
router.get('/history', async (req: Request, res) => {
  try {
    if (!req.user?.id) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const userId = req.user.id;
    const { limit = '50', offset = '0' } = req.query;

    // Cap pagination limit at 100 to prevent resource exhaustion
    const parsedLimit = Math.max(1, Math.min(parseInt(limit as string) || 50, 100));
    const parsedOffset = Math.max(parseInt(offset as string) || 0, 0);

    const transfers = await db
      .select()
      .from(p2pTransfers)
      .where(
        or(
          eq(p2pTransfers.senderId, userId),
          eq(p2pTransfers.receiverId, userId)
        )
      )
      .orderBy(desc(p2pTransfers.createdAt))
      .limit(parsedLimit)
      .offset(parsedOffset);

    res.json({
      success: true,
      data: transfers.map((t) => ({
        transferId: t.transferId,
        type: t.senderId === userId ? 'sent' : 'received',
        amount: t.amountToken !== null ? parseFloat(t.amountToken) : parseFloat(t.amountUSD),
        amountUSD: t.amountToken !== null ? parseFloat(t.amountUSD) : null,
        valuationStatus: t.amountToken !== null ? 'verified' : 'legacy-unverified',
        amountKES: t.amountToken !== null ? parseFloat(t.amountKES) : null,
        valuationPriceUsd: t.valuationPriceUsd === null ? null : parseFloat(t.valuationPriceUsd),
        valuationSourceIdentity: t.valuationSourceIdentity,
        valuationObservedAt: t.valuationObservedAt,
        valuationPolicyVersion: t.valuationPolicyVersion,
        currency: t.currency,
        status: t.status,
        reference: t.reference,
        createdAt: t.createdAt,
        completedAt: t.completedAt,
      })),
    });
  } catch (error: any) {
    console.error('P2P history error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to load history',
    });
  }
});

/**
 * GET /api/p2p-transfers/:transferId
 * Get transfer details
 * Auth: Requires upstream isAuthenticated middleware
 */
router.get('/:transferId', async (req: Request, res) => {
  try {
    if (!req.user?.id) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const userId = req.user.id;
    const { transferId } = req.params;

    const [transfer] = await db
      .select()
      .from(p2pTransfers)
      .where(eq(p2pTransfers.transferId, transferId))
      .limit(1);

    if (!transfer) {
      return res.status(404).json({
        success: false,
        error: 'Transfer not found',
      });
    }

    // Ensure user is involved in transfer
    if (transfer.senderId !== userId && transfer.receiverId !== userId) {
      return res.status(403).json({
        success: false,
        error: 'Access denied',
      });
    }

    res.json({
      success: true,
      data: {
        transferId: transfer.transferId,
        type: transfer.senderId === userId ? 'sent' : 'received',
        amount: transfer.amountToken !== null
          ? parseFloat(transfer.amountToken)
          : parseFloat(transfer.amountUSD),
        amountUSD: transfer.amountToken !== null ? parseFloat(transfer.amountUSD) : null,
        valuationStatus: transfer.amountToken !== null ? 'verified' : 'legacy-unverified',
        amountKES: transfer.amountToken !== null ? parseFloat(transfer.amountKES) : null,
        valuationPriceUsd: transfer.valuationPriceUsd === null ? null : parseFloat(transfer.valuationPriceUsd),
        valuationSourceIdentity: transfer.valuationSourceIdentity,
        valuationObservedAt: transfer.valuationObservedAt,
        valuationPolicyVersion: transfer.valuationPolicyVersion,
        currency: transfer.currency,
        status: transfer.status,
        reference: transfer.reference,
        createdAt: transfer.createdAt,
        completedAt: transfer.completedAt,
        senderKycTier: transfer.senderKycTier,
        receiverKycTier: transfer.receiverKycTier,
      },
    });
  } catch (error: any) {
    console.error('P2P transfer error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to load transfer',
    });
  }
});

export default router;
