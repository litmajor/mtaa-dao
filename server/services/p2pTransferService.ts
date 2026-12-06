import crypto from 'crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { accounts, accountTransactions } from '../../shared/accountSchema';
import { p2pTransfers } from '../../shared/p2pTransferSchema';
import { users } from '../../shared/schema';
import { db } from '../storage';
import { exchangeRateService } from './exchangeRateService';
import { kycService } from './kycService';
import { postPlatformTransfer } from './platformLedgerService';
import { transactionLimitService } from './transactionLimitService';

export interface P2PTransferInput {
  receiverId: string;
  amountUSD: number;
  currency: string;
  reference?: string;
  idempotencyKey: string;
}

export class P2PTransferError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
    public readonly code: string,
    public readonly data?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'P2PTransferError';
  }
}

export class P2PTransferService {
  async send(senderId: string, input: P2PTransferInput) {
    if (senderId === input.receiverId) {
      throw new P2PTransferError('Cannot send money to yourself', 400, 'SELF_TRANSFER');
    }

    const result = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`p2p-key:${input.idempotencyKey}`}))`);

      const [existingTransfer] = await tx
        .select()
        .from(p2pTransfers)
        .where(eq(p2pTransfers.idempotencyKey, input.idempotencyKey))
        .limit(1);

      if (existingTransfer) {
        if (
          existingTransfer.senderId !== senderId ||
          existingTransfer.receiverId !== input.receiverId ||
          Number(existingTransfer.amountUSD) !== input.amountUSD ||
          existingTransfer.currency.toUpperCase() !== input.currency.toUpperCase() ||
          (existingTransfer.reference ?? '') !== (input.reference ?? '')
        ) {
          throw new P2PTransferError('Idempotency key was already used for a different transfer', 409, 'IDEMPOTENCY_CONFLICT');
        }

        const [receiver] = await tx
          .select({ id: users.id, username: users.username })
          .from(users)
          .where(eq(users.id, existingTransfer.receiverId))
          .limit(1);

        return {
          transfer: existingTransfer,
          receiver: receiver ?? { id: existingTransfer.receiverId, username: null },
          amount: Number(existingTransfer.amountUSD),
          amountKES: Number(existingTransfer.amountKES),
          isDuplicate: true,
          kycInfo: {
            tier: existingTransfer.senderKycTier,
            dailyRemaining: Math.max(0, Number(existingTransfer.senderDailyLimit) - Number(existingTransfer.senderDailyUsed)),
            monthlyRemaining: Math.max(0, Number(existingTransfer.senderMonthlyLimit) - Number(existingTransfer.senderMonthlyUsed)),
          },
        };
      }

      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`p2p-sender:${senderId}`}))`);

      const [receiver] = await tx
        .select({ id: users.id, username: users.username })
        .from(users)
        .where(eq(users.id, input.receiverId))
        .limit(1);
      if (!receiver) throw new P2PTransferError('Receiver not found', 404, 'RECEIVER_NOT_FOUND');

      const senderAccounts = await tx
        .select()
        .from(accounts)
        .where(and(
          eq(accounts.userId, senderId),
          eq(accounts.accountType, 'wallet'),
          isNull(accounts.daoId),
          sql`UPPER(${accounts.currency}) = ${input.currency.toUpperCase()}`,
          eq(accounts.status, 'active'),
          eq(accounts.isBlocked, false),
        ))
        .limit(2);
      const receiverAccounts = await tx
        .select()
        .from(accounts)
        .where(and(
          eq(accounts.userId, input.receiverId),
          eq(accounts.accountType, 'wallet'),
          isNull(accounts.daoId),
          sql`UPPER(${accounts.currency}) = ${input.currency.toUpperCase()}`,
          eq(accounts.status, 'active'),
          eq(accounts.isBlocked, false),
        ))
        .limit(2);
      const senderAccount = senderAccounts[0];
      const receiverAccount = receiverAccounts[0];

      if (!senderAccount || !receiverAccount) {
        throw new P2PTransferError('An active sender and receiver wallet account is required', 409, 'WALLET_NOT_FOUND');
      }
      if (senderAccounts.length > 1 || receiverAccounts.length > 1) {
        throw new P2PTransferError('Multiple active wallet accounts exist for this currency', 409, 'WALLET_AMBIGUOUS');
      }
      if (senderAccount.id === receiverAccount.id) {
        throw new P2PTransferError('Cannot send money to the same wallet', 400, 'SELF_TRANSFER');
      }

      await tx.execute(sql`
        SELECT id FROM accounts
        WHERE id IN (${senderAccount.id}::uuid, ${receiverAccount.id}::uuid)
        ORDER BY id
        FOR UPDATE
      `);

      const [lockedSender] = await tx.select().from(accounts).where(eq(accounts.id, senderAccount.id)).limit(1);
      const [lockedReceiver] = await tx.select().from(accounts).where(eq(accounts.id, receiverAccount.id)).limit(1);

      if (!lockedSender || !lockedReceiver ||
          lockedSender.status !== 'active' || lockedReceiver.status !== 'active' ||
          lockedSender.isBlocked || lockedReceiver.isBlocked) {
        throw new P2PTransferError('Both wallet accounts must be active and unblocked', 409, 'WALLET_UNAVAILABLE');
      }
      if (lockedSender.currency.toUpperCase() !== input.currency.toUpperCase() ||
          lockedReceiver.currency.toUpperCase() !== input.currency.toUpperCase()) {
        throw new P2PTransferError('Both wallets must use the requested currency', 409, 'CURRENCY_MISMATCH');
      }

      const senderBalance = Number(lockedSender.balance);
      const senderLocked = Number(lockedSender.locked || '0');
      const receiverBalance = Number(lockedReceiver.balance);
      const amountKESRate = await exchangeRateService.getUSDtoKESRate();
      const amountKES = input.amountUSD * amountKESRate;
      const transferId = `P2P-${crypto.randomUUID()}`;
      const now = new Date();

      const limitCheck = await transactionLimitService.canTransact(
        senderId,
        input.amountUSD,
        'p2p_send',
        tx,
      );
      if (!limitCheck.allowed) {
        await transactionLimitService.recordTransaction(
          senderId,
          input.amountUSD,
          'p2p_send',
          'rejected',
          limitCheck.reason,
          tx,
        );
        return {
          denied: new P2PTransferError(limitCheck.reason || 'Transaction limit exceeded', 403, 'KYC_LIMIT_EXCEEDED', {
            tier: limitCheck.tier,
            dailyUsed: limitCheck.dailyUsed,
            dailyLimit: limitCheck.dailyLimit,
            monthlyUsed: limitCheck.monthlyUsed,
            monthlyLimit: limitCheck.monthlyLimit,
          }),
        };
      }

      if (senderBalance - senderLocked < input.amountUSD) {
        throw new P2PTransferError('Insufficient available balance', 400, 'INSUFFICIENT_BALANCE', {
          availableBalance: senderBalance - senderLocked,
          requestedAmount: input.amountUSD,
        });
      }
      if (lockedReceiver.maxBalance !== null &&
          lockedReceiver.maxBalance !== undefined &&
          receiverBalance + input.amountUSD > Number(lockedReceiver.maxBalance)) {
        throw new P2PTransferError('Receiver wallet balance limit would be exceeded', 409, 'RECEIVER_BALANCE_LIMIT');
      }

      const [senderTier, receiverTier] = await Promise.all([
        kycService.getCurrentTier(senderId),
        kycService.getCurrentTier(input.receiverId),
      ]);

      await postPlatformTransfer(tx, {
        reference: transferId,
        fromAccountId: lockedSender.id,
        toAccountId: lockedReceiver.id,
        amount: input.amountUSD.toFixed(8),
        currency: lockedSender.currency,
        description: `P2P transfer to ${receiver.username || receiver.id}`,
        metadata: { p2pTransferId: transferId },
      });

      const debit = await tx.execute(sql`
        UPDATE accounts
        SET balance = balance::numeric - ${input.amountUSD.toFixed(8)}::numeric,
            total_withdrawn = COALESCE(total_withdrawn::numeric, 0) + ${input.amountUSD.toFixed(8)}::numeric,
            total_transactions = COALESCE(total_transactions, 0) + 1,
            updated_at = ${now}
        WHERE id = ${lockedSender.id}::uuid
          AND status = 'active'
          AND COALESCE(is_blocked, false) = false
          AND balance::numeric - COALESCE(locked::numeric, 0) >= ${input.amountUSD.toFixed(8)}::numeric
        RETURNING balance::text AS balance_after, (balance::numeric + ${input.amountUSD.toFixed(8)}::numeric)::text AS balance_before
      `) as unknown as { rows: Array<{ balance_after: string; balance_before: string }> };
      if (!debit.rows.length) {
        throw new P2PTransferError('Insufficient available balance', 400, 'INSUFFICIENT_BALANCE');
      }

      const credit = await tx.execute(sql`
        UPDATE accounts
        SET balance = balance::numeric + ${input.amountUSD.toFixed(8)}::numeric,
            total_deposited = COALESCE(total_deposited::numeric, 0) + ${input.amountUSD.toFixed(8)}::numeric,
            total_transactions = COALESCE(total_transactions, 0) + 1,
            updated_at = ${now}
        WHERE id = ${lockedReceiver.id}::uuid
          AND status = 'active'
          AND COALESCE(is_blocked, false) = false
          AND (max_balance IS NULL OR balance::numeric + ${input.amountUSD.toFixed(8)}::numeric <= max_balance::numeric)
        RETURNING balance::text AS balance_after, (balance::numeric - ${input.amountUSD.toFixed(8)}::numeric)::text AS balance_before
      `) as unknown as { rows: Array<{ balance_after: string; balance_before: string }> };
      if (!credit.rows.length) {
        throw new P2PTransferError('Receiver wallet balance limit would be exceeded', 409, 'RECEIVER_BALANCE_LIMIT');
      }

      await tx.insert(accountTransactions).values([
        {
          accountId: lockedSender.id,
          transactionType: 'transfer',
          amount: input.amountUSD.toFixed(8),
          currency: lockedSender.currency,
          description: `P2P transfer to ${receiver.username || receiver.id}`,
          reference: transferId,
          fromAccountId: lockedSender.id,
          toAccountId: lockedReceiver.id,
          toUserId: input.receiverId,
          status: 'completed',
          balanceBefore: debit.rows[0].balance_before,
          balanceAfter: debit.rows[0].balance_after,
          metadata: JSON.stringify({ p2pTransferId: transferId, reference: input.reference }),
          createdAt: now,
          updatedAt: now,
        },
        {
          accountId: lockedReceiver.id,
          transactionType: 'transfer',
          amount: input.amountUSD.toFixed(8),
          currency: lockedReceiver.currency,
          description: `P2P transfer from ${senderId}`,
          reference: transferId,
          fromAccountId: lockedSender.id,
          toAccountId: lockedReceiver.id,
          fromUserId: senderId,
          status: 'completed',
          balanceBefore: credit.rows[0].balance_before,
          balanceAfter: credit.rows[0].balance_after,
          metadata: JSON.stringify({ p2pTransferId: transferId, reference: input.reference }),
          createdAt: now,
          updatedAt: now,
        },
      ]);

      const [transfer] = await tx.insert(p2pTransfers).values({
        transferId,
        senderId,
        receiverId: input.receiverId,
        amountUSD: input.amountUSD.toFixed(2),
        amountKES: amountKES.toFixed(2),
        currency: lockedSender.currency,
        status: 'completed',
        senderKycTier: senderTier.tier,
        receiverKycTier: receiverTier.tier,
        senderDailyLimit: senderTier.dailyLimit.toString(),
        senderMonthlyLimit: senderTier.monthlyLimit.toString(),
        senderDailyUsed: ((limitCheck.dailyUsed || 0) + input.amountUSD).toString(),
        senderMonthlyUsed: ((limitCheck.monthlyUsed || 0) + input.amountUSD).toString(),
        reference: input.reference,
        idempotencyKey: input.idempotencyKey,
        completedAt: now,
      }).returning();

      await transactionLimitService.recordTransaction(
        senderId,
        input.amountUSD,
        'p2p_send',
        'approved',
        undefined,
        tx,
      );

      return {
        transfer,
        receiver,
        amount: input.amountUSD,
        amountKES,
        isDuplicate: false,
        kycInfo: {
          tier: limitCheck.tier,
          dailyRemaining: Math.max(0, (limitCheck.dailyLimit || 0) - (limitCheck.dailyUsed || 0) - input.amountUSD),
          monthlyRemaining: Math.max(0, (limitCheck.monthlyLimit || 0) - (limitCheck.monthlyUsed || 0) - input.amountUSD),
        },
      };
    });

    if ('denied' in result) throw result.denied;
    return result;
  }
}

export const p2pTransferService = new P2PTransferService();
