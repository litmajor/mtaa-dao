import { kwetu } from '../core/kwetu';
import { storage } from '../storage';
import { db } from '../db';
import { daoMemberships } from '../../shared/schema';
import { eq, and } from 'drizzle-orm';
import { pendingActionService } from './pendingActionService';
import { logger } from '../utils/logger';

/**
 * Action types that move treasury money. An agent-prepared action never executes these:
 * spending needs the DAO's own authorization path (withdrawal proposal, signers and
 * timelock), and a pending-action token plus membership is not that.
 */
const MONEY_MOVING_ACTIONS = new Set(['withdraw', 'open_withdrawal']);

export class KwetuActionError extends Error {
  constructor(public code: string, message: string) {
    super(message);
    this.name = 'KwetuActionError';
  }
}

function assertMayExecute(pending: { userId: string; daoId?: string | null; actionType: string }, executingUserId: string) {
  // The token belongs to the user it was prepared for.
  if (!pending.userId || pending.userId !== executingUserId) {
    throw new KwetuActionError('NOT_ACTION_OWNER', 'This pending action was not prepared for you');
  }
  // Every action is scoped to a DAO; without one there is nothing to authorize against.
  if (!pending.daoId) {
    throw new KwetuActionError('DAO_REQUIRED', 'Pending action has no DAO to authorize against');
  }
  if (MONEY_MOVING_ACTIONS.has(pending.actionType)) {
    throw new KwetuActionError(
      'AGENT_EXECUTION_NOT_AUTHORIZED',
      'Agents prepare treasury withdrawals but cannot execute them. Submit a withdrawal proposal through the DAO treasury.'
    );
  }
}

class KwetuService {
  async safeExecuteAction(pendingActionToken: string, executingUserId: string) {
    // Check before consuming, so a refused action does not burn the token.
    const preview = await pendingActionService.getPendingAction(pendingActionToken);
    if (!preview) throw new Error('Pending action not found or expired');
    assertMayExecute(preview, executingUserId);

    // Consume pending action (atomic claim), then check again on what was actually claimed.
    const pending = await pendingActionService.consumePendingAction(pendingActionToken);
    if (!pending) throw new Error('Pending action not found or expired');
    assertMayExecute(pending, executingUserId);

    // Enforce creator binding: only the user for whom the action was created may confirm it
    if (!pending.userId || pending.userId !== executingUserId) {
      throw new Error('Pending action does not belong to the authenticated user');
    }

    // Permission check: ensure user is an active, unbanned member of DAO
    if (pending.daoId) {
      const membership = await db
        .select()
        .from(daoMemberships)
        .where(
          and(
            eq(daoMemberships.daoId, pending.daoId),
            eq(daoMemberships.userId, executingUserId),
            eq(daoMemberships.status, 'approved'),
            eq(daoMemberships.isBanned, false)
          )
        )
        .limit(1);

      if (!membership || membership.length === 0) {
        throw new Error('User lacks active membership/permissions for this DAO');
      }
    }

    // Execute based on action type
    let result: any = null;
    try {
      switch (pending.actionType) {
        case 'create_proposal':
          result = await storage.createProposal({ ...pending.payload, createdAt: new Date(), updatedAt: new Date() });
          break;
        case 'cast_vote':
          result = await storage.createVote(pending.payload);
          break;
        case 'open_withdrawal':
        case 'withdraw':
          throw new KwetuActionError(
            'AGENT_EXECUTION_NOT_AUTHORIZED',
            'Direct agent-initiated treasury execution is disabled. Use governance proposals and multisig approval under /api/v1/daos/:daoId/treasury/multisig.'
          );
        default:
          throw new Error(`Unsupported action type: ${pending.actionType}`);
      }

      // Log audit
      try {
        await storage.createAuditLog({
          timestamp: new Date(),
          userId: executingUserId,
          action: pending.actionType,
          resource: 'kwetu_pending_action',
          resourceId: pending.token,
          method: 'EXECUTE',
          endpoint: '/kwetu/pending-actions',
          ipAddress: 'system',
          userAgent: 'kwetu-service',
          status: 200,
          details: { daoId: pending.daoId, payload: pending.payload, result },
          severity: 'medium',
          category: 'governance',
        });
      } catch (e) {
        logger.warn('Failed to write audit log for pending action:', { error: e });
      }

      return result;
    } catch (error) {
      // In case of failure, create audit record with error
      try {
        await storage.createAuditLog({
          timestamp: new Date(),
          userId: executingUserId,
          action: pending.actionType,
          resource: 'kwetu_pending_action',
          resourceId: pending.token,
          method: 'EXECUTE',
          endpoint: '/kwetu/pending-actions',
          ipAddress: 'system',
          userAgent: 'kwetu-service',
          status: 500,
          details: { daoId: pending.daoId, payload: pending.payload, error: (error as Error).message },
          severity: 'high',
          category: 'governance',
        });
      } catch (e) {
        logger.warn('Failed to write failed audit log for pending action:', { error: e });
      }
      throw error;
    }
  }
}

export const kwetuService = new KwetuService();
