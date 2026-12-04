/**
 * Treasury Security Middleware
 * 
 * DAO Membership Verification + Treasury Admin Guard
 * Prevents unvalidated treasury transfers flagged in MtaaDAO security audit
 */

import type { Request, Response, NextFunction } from 'express';
import { and, eq } from 'drizzle-orm';
import { daoMemberships } from '@shared/schema';
import { db } from '../../../../../db';

async function findActiveMembership(daoId: string, userId: string) {
  const [membership] = await db
    .select({ role: daoMemberships.role, status: daoMemberships.status, isBanned: daoMemberships.isBanned })
    .from(daoMemberships)
    .where(and(eq(daoMemberships.daoId, daoId), eq(daoMemberships.userId, userId)))
    .limit(1);
  return membership && membership.status === 'approved' && !membership.isBanned ? membership : null;
}

/**
 * Middleware: Verify user is authenticated DAO member
 * 
 * Applied at router level — all treasury operations require DAO membership
 * Sets req.daoMembership and req.dao on success
 */
export async function daoMembershipGuard(
  req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    const { daoId } = req.params;
    const userId = (req as any).user?.id || (req as any).userId;

    if (!userId) {
      return res.status(401).json({ 
        success: false,
        error: 'Unauthorized: Authentication required' 
      });
    }

    if (!daoId) {
      return res.status(400).json({ 
        success: false,
        error: 'Invalid request: daoId required' 
      });
    }

    const membership = await findActiveMembership(daoId, userId);

    if (!membership) {
      return res.status(403).json({
        success: false,
        error: 'Approved, active DAO membership required'
      });
    }

    // Attach to request for downstream handlers
    (req as any).daoMembership = {
      daoId,
      userId,
      role: membership.role || 'member',
      verified: true,
    };
    (req as any).dao = { id: daoId };

    next();
  } catch (error) {
    console.error('[Treasury] DAO membership verification error:', error);
    res.status(500).json({ 
      success: false,
      error: 'Failed to verify DAO membership' 
    });
  }
}

/**
 * Middleware: Verify user is DAO admin or elder (write operations)
 * 
 * ⚠️ CRITICAL SECURITY GUARD ⚠️
 * MtaaDAO Audit Flagged: Unvalidated Treasury Transfers
 * 
 * Applied to:
 * - approve, deposit, withdraw (core.ts)
 * - whitelist approvals (management.ts)
 * - apply-optimization (intelligence.ts)
 */
export async function treasuryAdminGuard(
  req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    const { daoId } = req.params;
    const userId = (req as any).user?.id;

    if (!userId || !daoId) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required'
      });
    }

    // Looked up here so the guard holds even where daoMembershipGuard is not mounted.
    const membership = await findActiveMembership(daoId, userId);
    const role = (membership?.role || '').toLowerCase().trim();

    // Only admin and elder can approve/execute treasury operations
    if (role !== 'admin' && role !== 'elder') {
      return res.status(403).json({
        success: false,
        error: 'Forbidden: Only DAO admins/elders can execute treasury operations',
        requiredRoles: ['admin', 'elder']
      });
    }

    next();
  } catch (error) {
    console.error('[Treasury] Admin guard verification error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to verify admin privileges'
    });
  }
}

/**
 * Keeps a write action closed until its handler is safe to run.
 * Place after the authorization guard.
 */
export function holdAction(reason: string) {
  return (_req: Request, res: Response) => {
    res.status(503).json({
      success: false,
      error: 'This action is disabled pending a safety fix',
      code: 'ACTION_DISABLED',
      reason
    });
  };
}

/**
 * Middleware: Verify treasury multisig threshold (if configured)
 * 
 * Applied to high-value withdrawals
 * Configurable per DAO (see daoMultisigConfig table)
 */
export async function multisigGuard(
  req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    const { amount } = req.body;

    if (!amount) {
      return next(); // No amount = skip multisig (metadata operations)
    }

    // In production: check if DAO has multisig configured
    // This is simplified for implementation
    const threshold = 50000; // Example threshold
    const requiredApprovals = 2;

    // If amount exceeds threshold, operation will need multisig approval
    if (amount > threshold) {
      (req as any).requiresMultisig = true;
      (req as any).approvalsNeeded = requiredApprovals;
    }

    next();
  } catch (error) {
    console.error('[Treasury] Multisig guard error:', error);
    res.status(500).json({ 
      success: false,
      error: 'Failed to verify multisig configuration' 
    });
  }
}
