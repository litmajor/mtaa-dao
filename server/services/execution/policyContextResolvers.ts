import { and, eq, isNull, sql } from 'drizzle-orm';
import { db, pool } from '../../db';
import {
  proposalExecutionQueue,
  treasuryWhitelist,
  wallets,
} from '../../../shared/schema';
import { TreasuryService } from '../treasuryService';
import { TreasuryValidationService } from '../treasuryValidationService';
import type {
  CexCredentialContext,
  DaoPolicyContext,
} from './executionPolicyService';

export async function resolvePersonalWalletOwner(
  userId: string,
  walletId: string,
  address: string
): Promise<boolean> {
  const rows = await db
    .select({ id: wallets.id, address: wallets.address })
    .from(wallets)
    .where(
      and(
        eq(wallets.id, walletId),
        eq(wallets.userId, userId),
        eq(wallets.isActive, true),
        isNull(wallets.daoId)
      )
    )
    .limit(1);

  if (rows.length === 0) return false;
  return rows[0].address?.toLowerCase() === address.toLowerCase();
}

export async function resolveCexCredential(
  credentialId: string,
  userId: string
): Promise<CexCredentialContext | null> {
  const result = await pool.query(
    `SELECT id, user_id, exchange, is_active, is_sandbox, permissions
     FROM cex_credentials
     WHERE id = $1 AND user_id = $2
     LIMIT 1`,
    [credentialId, userId]
  );

  if (result.rows.length === 0) return null;
  const row = result.rows[0];
  const perms =
    row.permissions && typeof row.permissions === 'object' ? row.permissions : {};

  return {
    id: row.id,
    userId: row.user_id,
    exchange: row.exchange,
    isActive: Boolean(row.is_active),
    canTrade: perms.canTrade !== false,
    canWithdraw: Boolean(perms.canWithdraw || perms.withdraw),
    environment: row.is_sandbox ? 'sandbox' : 'production',
  };
}

export async function resolveDaoPolicyContext(
  daoId: string,
  proposalId: string,
  recipientAddress: string
): Promise<DaoPolicyContext | null> {
  const [isFrozen, whitelistRows, proposalRows, limits] = await Promise.all([
    TreasuryService.isFrozen(daoId),
    db
      .select({ id: treasuryWhitelist.id, expiresAt: treasuryWhitelist.expiresAt })
      .from(treasuryWhitelist)
      .where(
        and(
          eq(treasuryWhitelist.daoId, daoId),
          sql`LOWER(${treasuryWhitelist.walletAddress}) = LOWER(${recipientAddress})`,
          eq(treasuryWhitelist.status, 'approved')
        )
      )
      .limit(1),
    db
      .select({ id: proposalExecutionQueue.id })
      .from(proposalExecutionQueue)
      .where(
        and(
          eq(proposalExecutionQueue.daoId, daoId),
          eq(proposalExecutionQueue.proposalId, proposalId),
          eq(proposalExecutionQueue.status, 'settlement_pending')
        )
      )
      .limit(1),
    TreasuryValidationService.getTreasuryLimits(daoId),
  ]);

  const now = new Date();
  const whitelistEntry = whitelistRows[0];
  const isWhitelistedRecipient = Boolean(
    whitelistEntry && (!whitelistEntry.expiresAt || whitelistEntry.expiresAt > now)
  );

  return {
    isFrozen,
    isWhitelistedRecipient,
    proposalApproved: proposalRows.length > 0,
    limits,
    usage: {
      treasuryBalanceUSD: Number.MAX_SAFE_INTEGER / 2,
      dailySpentUSD: 0,
      monthlySpentUSD: 0,
    },
  };
}
