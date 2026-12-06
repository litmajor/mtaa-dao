import express, { type Request, type Response } from 'express';
import { and, desc, eq } from 'drizzle-orm';
import { isAuthenticated } from '../../../auth';
import { db } from '../../../db';
import { requireDAORole } from '../../../middleware/rbac';
import { createRateLimiter } from '../../../middleware/rateLimiting';
import {
  daos,
  treasuryMultisigTransactions,
} from '../../../../shared/schema';
import { treasuryOnchainService } from '../../../services/treasuryOnchainService';

const router = express.Router({ mergeParams: true });

const readLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 30,
  keyGenerator: (req: any) => `dao-multisig-read:${req.user?.id || req.ip}`,
});

const writeLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 10,
  keyGenerator: (req: any) => `dao-multisig-write:${req.user?.id || req.ip}`,
});

const memberRoles = ['member', 'elder', 'manager', 'rebalancer', 'secretary', 'admin', 'owner'] as const;
const adminRoles = ['owner', 'admin', 'elder'] as const;

function getUserId(req: Request): string | null {
  return (req as any).user?.id || (req as any).user?.claims?.sub || null;
}

router.use('/:daoId', requireDAORole(...memberRoles));

router.post('/:daoId', isAuthenticated, requireDAORole(...adminRoles), writeLimiter, async (req: Request, res: Response) => {
  return res.status(409).json({
    success: false,
    error: 'Database-only multisig configuration is disabled; register the deployed ChamaTreasury through the unified treasury API',
  });
});

router.get('/:daoId', isAuthenticated, readLimiter, async (req: Request, res: Response) => {
  try {
    const { daoId } = req.params;
    const skip = Math.max(0, parseInt(String(req.query.skip || '0')) || 0);
    const limit = Math.min(100, Math.max(1, parseInt(String(req.query.limit || '20')) || 20));

    const all = await db.select()
      .from(treasuryMultisigTransactions)
      .where(eq(treasuryMultisigTransactions.daoId, daoId))
      .orderBy(desc(treasuryMultisigTransactions.createdAt));

    return res.json({
      success: true,
      data: {
        daoId,
        multisigs: all.slice(skip, skip + limit).map((tx) => ({
          multisigId: tx.multisigWalletId,
          transactionId: tx.id,
          daoId: tx.daoId,
          status: tx.status,
          recipient: tx.recipient,
          amount: tx.amount,
          currency: tx.currency,
          requiredSignatures: tx.requiredSignatures,
          currentSignatures: tx.currentSignatures,
          createdAt: tx.createdAt,
        })),
        total: all.length,
        skip,
        limit,
      },
    });
  } catch (error) {
    console.error('Failed to list DAO multisig transactions:', error);
    return res.status(500).json({ success: false, error: 'Failed to list DAO multisig transactions' });
  }
});

router.get('/:daoId/:id', isAuthenticated, readLimiter, async (req: Request, res: Response) => {
  try {
    const { daoId, id } = req.params;
    const [transaction] = await db.select()
      .from(treasuryMultisigTransactions)
      .where(and(
        eq(treasuryMultisigTransactions.id, id),
        eq(treasuryMultisigTransactions.daoId, daoId),
      ))
      .limit(1);

    if (!transaction) {
      return res.status(404).json({ success: false, error: 'Multisig transaction not found' });
    }
    return res.json({ success: true, data: transaction });
  } catch (error) {
    console.error('Failed to get DAO multisig transaction:', error);
    return res.status(500).json({ success: false, error: 'Failed to get DAO multisig transaction' });
  }
});

router.post('/:daoId/:id/approve', isAuthenticated, requireDAORole(...adminRoles), writeLimiter, async (req: Request, res: Response) => {
  try {
    const { daoId, id } = req.params;
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ success: false, error: 'Authentication required' });

    const [transaction] = await db.select({ daoId: treasuryMultisigTransactions.daoId })
      .from(treasuryMultisigTransactions)
      .where(eq(treasuryMultisigTransactions.id, id))
      .limit(1);
    if (!transaction || transaction.daoId !== daoId) {
      return res.status(404).json({ success: false, error: 'Multisig transaction not found' });
    }

    return res.status(409).json({
      success: false,
      error: 'Detached signatures are disabled; submit a wallet confirmation through the unified treasury multisig API',
    });
  } catch (error) {
    console.error('Failed to approve DAO multisig transaction:', error);
    return res.status(500).json({ success: false, error: 'Failed to approve transaction' });
  }
});

router.post('/:daoId/:id/reject', isAuthenticated, requireDAORole(...adminRoles), writeLimiter, async (req: Request, res: Response) => {
  try {
    const { daoId, id } = req.params;
    const userId = getUserId(req);
    const [transaction] = await db.select()
      .from(treasuryMultisigTransactions)
      .where(and(
        eq(treasuryMultisigTransactions.id, id),
        eq(treasuryMultisigTransactions.daoId, daoId),
      ))
      .limit(1);
    if (!transaction) {
      return res.status(404).json({ success: false, error: 'Multisig transaction not found' });
    }
    if (transaction.status !== 'pending') {
      return res.status(409).json({ success: false, error: `Transaction is ${transaction.status}` });
    }

    const metadata = transaction.metadata && typeof transaction.metadata === 'object'
      ? transaction.metadata as Record<string, unknown>
      : {};
    if (
      metadata.onChainProposalId !== undefined ||
      (typeof metadata.proposalId === 'string' && /^\d+$/.test(metadata.proposalId))
    ) {
      return res.status(409).json({
        success: false,
        error: 'On-chain proposals must be cancelled through the unified treasury multisig API',
      });
    }

    const [updated] = await db.update(treasuryMultisigTransactions)
      .set({
        status: 'rejected',
        metadata: {
          ...(transaction.metadata && typeof transaction.metadata === 'object' ? transaction.metadata : {}),
          rejectedAt: new Date().toISOString(),
          rejectedBy: userId,
          rejectionReason: typeof req.body?.reason === 'string' ? req.body.reason : null,
        },
        updatedAt: new Date(),
      })
      .where(and(
        eq(treasuryMultisigTransactions.id, id),
        eq(treasuryMultisigTransactions.daoId, daoId),
        eq(treasuryMultisigTransactions.status, 'pending')
      ))
      .returning({ id: treasuryMultisigTransactions.id });
    if (!updated) {
      return res.status(409).json({ success: false, error: 'Draft changed before it could be rejected' });
    }

    return res.json({ success: true, data: { transactionId: id, status: 'rejected', rejectedBy: userId } });
  } catch (error) {
    console.error('Failed to reject DAO multisig transaction:', error);
    return res.status(500).json({ success: false, error: 'Failed to reject transaction' });
  }
});

router.get('/:daoId/:id/pending', isAuthenticated, readLimiter, async (req: Request, res: Response) => {
  try {
    const { daoId, id } = req.params;
    const pending = await db.select()
      .from(treasuryMultisigTransactions)
      .where(and(
        eq(treasuryMultisigTransactions.daoId, daoId),
        eq(treasuryMultisigTransactions.status, 'pending'),
      ))
      .orderBy(desc(treasuryMultisigTransactions.createdAt));
    const filtered = pending.filter((tx) => tx.multisigWalletId === id || id === 'all');
    return res.json({ success: true, data: { daoId, pending: filtered } });
  } catch (error) {
    console.error('Failed to list pending DAO multisig transactions:', error);
    return res.status(500).json({ success: false, error: 'Failed to list pending transactions' });
  }
});

router.post('/:daoId/:id/signers', isAuthenticated, requireDAORole(...adminRoles), writeLimiter, async (req: Request, res: Response) => {
  return res.status(409).json({
    success: false,
    error: 'Database-only signer changes are disabled; signer updates must be executed by the treasury contract',
  });
});

router.get('/:daoId/:id/signers', isAuthenticated, readLimiter, async (req: Request, res: Response) => {
  try {
    const { daoId } = req.params;
    const [dao] = await db.select({ chamaTreasuryAddress: daos.chamaTreasuryAddress })
      .from(daos)
      .where(eq(daos.id, daoId))
      .limit(1);
    if (!dao) return res.status(404).json({ success: false, error: 'DAO not found' });
    if (!dao.chamaTreasuryAddress) {
      return res.json({ success: true, data: { daoId, signers: [] } });
    }
    const runtimeConfig = await treasuryOnchainService.getTreasuryRuntimeConfig(dao.chamaTreasuryAddress);
    const signers = runtimeConfig.signers;
    return res.json({
      success: true,
      data: { daoId, signers: signers.map((address, index) => ({
        id: `${daoId}-${index}`,
        address,
        active: true,
      })) },
    });
  } catch (error) {
    console.error('Failed to list DAO multisig signers:', error);
    return res.status(500).json({ success: false, error: 'Failed to list signers' });
  }
});

router.put('/:daoId/:id/config', isAuthenticated, requireDAORole(...adminRoles), writeLimiter, async (req: Request, res: Response) => {
  return res.status(409).json({
    success: false,
    error: 'Database-only threshold changes are disabled; threshold updates must be executed by the treasury contract',
  });
});

export default router;
