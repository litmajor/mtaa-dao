/**
 * Withdrawal lifecycle: one record per approved withdrawal instruction.
 *
 * Two settlement paths, chosen once when the record is created and never changed:
 *   ledger   money moves outside the contract (M-Pesa, cash). An authorised officer records the
 *            payout with evidence. Final state: settled.
 *   onchain  the treasury is in LIVE_VAULT mode. Signers propose, confirm and execute from their own
 *            wallets (treasurySignerService). This service only watches the chain.
 *            authorised -> awaiting_chain -> proposed -> execution_submitted -> execution_included
 *            -> confirmed -> reconciled.
 *
 * Rules this file keeps:
 *   - The backend never submits a chain transaction here, so a crash and a retry cannot pay twice.
 *   - The chain is authoritative: reconciliation reads the proposal and the execution event.
 *   - Every state change is a compare-and-swap on the current state.
 *   - Accounting (financial operation, vault transaction, proposal completion) is finalised by an
 *     idempotent step that the worker repeats until it is done.
 */
import { currencyMatchesAsset, displaySymbol, findAssetByAddress, verifiedDecimals } from './assetRegistry';
import { ethers } from 'ethers';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db';
import {
  daoMemberships,
  daoTreasuryDeployments,
  daos,
  proposalExecutionQueue,
  proposals,
  treasuryActivations,
  treasuryOnchainActions,
  treasuryWithdrawals,
  users,
  vaults,
  vaultTransactions,
  type TreasuryWithdrawalState,
} from '../../shared/schema';
import { financialOperationService } from './financialOperationService';
import { findReferenceOwner, normalizeReference } from './payoutReferenceGuard';
import type { ChainReceipt } from './treasurySignerService';

export class WithdrawalError extends Error {
  constructor(public status: number, message: string, public code: string) {
    super(message);
    this.name = 'WithdrawalError';
  }
}

export type WithdrawalRow = typeof treasuryWithdrawals.$inferSelect;

const TERMINAL: TreasuryWithdrawalState[] = ['reconciled', 'settled'];
const REOPENABLE: TreasuryWithdrawalState[] = ['failed', 'cancelled', 'expired'];
const WATCHED: TreasuryWithdrawalState[] = [
  'awaiting_chain', 'proposed', 'execution_submitted', 'execution_included', 'confirmed',
];
export const withdrawalReason = (id: string) => `mtaadao:withdrawal:${id}`;
const isUnique = (err: any) => err?.code === '23505' || err?.cause?.code === '23505';
const sameAddr = (a?: string | null, b?: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
const confirmationDepth = () => Number(process.env.TREASURY_CONFIRMATIONS || 3);
const MAX_DECIMALS = 18; // upper bound when the treasury's token is not known yet
const MAX_FEE_BPS = 100n; // the treasury caps its fee at 1%

// ---------------------------------------------------------------------------
// Chain reads

export interface ChainProposal {
  kind: number; // 0 withdrawal, 1 admin
  status: number; // 0 pending, 1 approved, 2 executed, 3 cancelled
  confirmations: number;
  required: number;
  recipient: string;
  amount: bigint;
  executableAfter: number;
  expiresAt: number;
  stale: boolean;
  expired: boolean;
}

export interface WithdrawalChain {
  treasuryMode(treasury: string): Promise<'ledger_only' | 'live_vault'>;
  stablecoin(treasury: string): Promise<string>;
  /** Decimals of a settlement token, read from the token and checked against the approved asset list. */
  tokenDecimals(token: string): Promise<number>;
  readProposal(treasury: string, proposalId: string): Promise<ChainProposal | null>;
  findExecution(treasury: string, proposalId: string, fromBlock: number): Promise<{ txHash: string; blockNumber: number } | null>;
  getReceipt(hash: string): Promise<ChainReceipt | null>;
  blockNumber(): Promise<number>;
}

const TREASURY_ABI = [
  'function mode() view returns (uint8)',
  'function stablecoin() view returns (address)',
  'function getProposal(uint256) view returns (uint8 proposalType, address proposedBy, address recipient, uint256 amount, uint256 amountKES, string reason, uint8 status, uint256 confirmations, uint256 executableAfter, bool cancelled, uint256 loanApyBp)',
  'function getProposalMeta(uint256) view returns (uint8 kind, uint256 required, uint256 epoch, uint256 expiresAt, uint256 cancelVotes, bool stale, bool expired)',
  'event ProposalExecuted(uint256 indexed proposalId, address indexed executedBy, address indexed recipient, uint256 amount)',
];
const TRANSFER_TOPIC = ethers.id('Transfer(address,address,uint256)');

export function createEthersWithdrawalChain(): WithdrawalChain {
  let provider: ethers.JsonRpcProvider | null = null;
  const p = () => {
    if (!provider) {
      const rpc = process.env.CELO_RPC_URL;
      if (!rpc) throw new WithdrawalError(503, 'CELO_RPC_URL is not configured', 'CHAIN_UNAVAILABLE');
      provider = new ethers.JsonRpcProvider(rpc);
    }
    return provider;
  };
  const c = (a: string) => new ethers.Contract(a, TREASURY_ABI, p());
  const decimalsCache = new Map<string, number>();
  return {
    async tokenDecimals(token) {
      const k = token.toLowerCase();
      if (!decimalsCache.has(k)) {
        const raw = await new ethers.Contract(token, ['function decimals() view returns (uint8)'], p()).getFunction('decimals')();
        decimalsCache.set(k, verifiedDecimals(token, Number(raw)));
      }
      return decimalsCache.get(k)!;
    },
    async treasuryMode(t) {
      return Number(await c(t).getFunction('mode')()) === 1 ? 'live_vault' : 'ledger_only';
    },
    async stablecoin(t) {
      return ethers.getAddress(await c(t).getFunction('stablecoin')());
    },
    async readProposal(t, id) {
      const k = c(t);
      try {
        const [pr, meta] = await Promise.all([k.getFunction('getProposal')(id), k.getFunction('getProposalMeta')(id)]);
        return {
          kind: Number(meta.kind),
          status: Number(pr.status),
          confirmations: Number(pr.confirmations),
          required: Number(meta.required),
          recipient: ethers.getAddress(pr.recipient),
          amount: BigInt(pr.amount),
          executableAfter: Number(pr.executableAfter),
          expiresAt: Number(meta.expiresAt),
          stale: Boolean(meta.stale),
          expired: Boolean(meta.expired),
        };
      } catch (err: any) {
        if (err?.code === 'CALL_EXCEPTION') return null; // no such proposal
        throw err;
      }
    },
    async findExecution(t, id, fromBlock) {
      const k = c(t);
      const logs = await k.queryFilter(k.filters.ProposalExecuted(BigInt(id)), fromBlock, 'latest');
      const l = logs[logs.length - 1];
      return l ? { txHash: l.transactionHash, blockNumber: l.blockNumber } : null;
    },
    async getReceipt(hash) {
      const r = await p().getTransactionReceipt(hash);
      if (!r) return null;
      return {
        status: r.status ?? 0,
        blockNumber: r.blockNumber,
        confirmations: await r.confirmations(),
        logs: r.logs.map((l) => ({ address: l.address, topics: [...l.topics], data: l.data })),
      };
    },
    async blockNumber() {
      return p().getBlockNumber();
    },
  };
}

// ---------------------------------------------------------------------------
// Helpers

function toUnits(amount: string, decimals: number = MAX_DECIMALS): bigint {
  try {
    return ethers.parseUnits(amount, decimals);
  } catch {
    throw new WithdrawalError(400, `amount must be a positive decimal with at most ${decimals} decimal places`, 'BAD_AMOUNT');
  }
}

/** Decimals of the token a treasury holds. */
async function treasuryDecimals(chain: WithdrawalChain, treasury: string): Promise<number> {
  return chain.tokenDecimals(await chain.stablecoin(treasury));
}

async function load(id: string): Promise<WithdrawalRow> {
  const [w] = await db.select().from(treasuryWithdrawals).where(eq(treasuryWithdrawals.id, id)).limit(1);
  if (!w) throw new WithdrawalError(404, 'Withdrawal not found', 'NOT_FOUND');
  return w;
}

/** Compare-and-swap on state. Returns the updated row, or null if the state had already moved. */
async function move(
  id: string,
  from: TreasuryWithdrawalState[],
  patch: Partial<typeof treasuryWithdrawals.$inferInsert>
): Promise<WithdrawalRow | null> {
  const [row] = await db
    .update(treasuryWithdrawals)
    .set({ ...patch, updatedAt: new Date() })
    .where(and(eq(treasuryWithdrawals.id, id), inArray(treasuryWithdrawals.state, from)))
    .returning();
  return row ?? null;
}

// ---------------------------------------------------------------------------
// Creation

export async function createWithdrawal(
  input: {
    daoId: string;
    proposalId: string;
    executionId?: string | null;
    recipient: string;
    amount: string;
    currency: string;
    createdBy: string;
  },
  chain: WithdrawalChain = createEthersWithdrawalChain()
): Promise<WithdrawalRow> {
  const [existing] = await db.select().from(treasuryWithdrawals).where(eq(treasuryWithdrawals.proposalId, input.proposalId)).limit(1);
  if (existing) return existing; // idempotent

  const [proposal] = await db
    .select({ id: proposals.id, daoId: proposals.daoId, status: proposals.status })
    .from(proposals)
    .where(eq(proposals.id, input.proposalId))
    .limit(1);
  if (!proposal || proposal.daoId !== input.daoId) throw new WithdrawalError(404, 'Proposal not found for this DAO', 'NOT_FOUND');
  if (!['passed', 'executing'].includes(String(proposal.status))) {
    throw new WithdrawalError(409, `Proposal is ${proposal.status}, not approved`, 'NOT_APPROVED');
  }
  const recipient = String(input.recipient || '').trim();
  const currency = String(input.currency || '').trim();
  if (!recipient || recipient.length > 255) throw new WithdrawalError(400, 'recipient is required', 'BAD_RECIPIENT');
  if (!currency) throw new WithdrawalError(400, 'currency is required', 'BAD_CURRENCY');
  toUnits(input.amount); // validates positive, precision
  if (!(Number(input.amount) > 0)) throw new WithdrawalError(400, 'amount must be greater than zero', 'BAD_AMOUNT');

  // The mode is decided from the chain, never guessed: if the chain cannot be read, creation fails
  // and the proposal stays waiting for settlement.
  const [dep] = await db.select().from(daoTreasuryDeployments).where(eq(daoTreasuryDeployments.daoId, input.daoId)).limit(1);
  let mode: 'ledger' | 'onchain' = 'ledger';
  if (dep && dep.status === 'deployed' && dep.address) {
    mode = (await chain.treasuryMode(dep.address)) === 'live_vault' ? 'onchain' : 'ledger';
  }
  if (mode === 'onchain' && !ethers.isAddress(recipient)) {
    throw new WithdrawalError(400, 'An on-chain withdrawal needs a wallet address as recipient', 'BAD_RECIPIENT');
  }
  if (mode === 'onchain') {
    // The amount must fit the treasury's own token, and be in that token.
    const token = await chain.stablecoin(dep!.address!);
    toUnits(input.amount, await chain.tokenDecimals(token));
    if (findAssetByAddress(token) && !currencyMatchesAsset(currency, token)) {
      throw new WithdrawalError(409, `This treasury holds ${displaySymbol(token)}; the withdrawal must be in that asset.`, 'WRONG_ASSET');
    }
  }

  const op = await financialOperationService.createOperation({
    operationType: 'disbursement',
    sourceDomain: `dao_treasury:${input.daoId}`,
    destinationDomain: 'external_recipient',
    asset: currency,
    amount: input.amount,
    idempotencyKey: `withdrawal:${input.proposalId}`,
    actor: input.createdBy,
  });
  // Two requests for the same proposal share one operation. If the other one moves it first, that is fine.
  const ORDER = ['initiated', 'awaiting_authorization', 'authorized', 'settlement_pending'];
  const advanceTo = async (target: 'authorized' | 'settlement_pending') => {
    const current = await financialOperationService.getOperation(op.id);
    if (ORDER.indexOf(current.status) >= ORDER.indexOf(target)) return;
    try {
      await financialOperationService.transitionOperation(op.id, target, {
        actor: input.createdBy,
        details: { proposalId: input.proposalId, mode },
      });
    } catch (err) {
      const after = await financialOperationService.getOperation(op.id);
      if (ORDER.indexOf(after.status) < ORDER.indexOf(target)) throw err;
    }
  };
  await advanceTo('authorized');
  await advanceTo('settlement_pending');

  const [row] = await db
    .insert(treasuryWithdrawals)
    .values({
      daoId: input.daoId,
      proposalId: input.proposalId,
      executionId: input.executionId ?? null,
      operationId: op.id,
      settlementMode: mode,
      state: mode === 'ledger' ? 'authorized' : 'awaiting_chain',
      recipient: mode === 'onchain' ? ethers.getAddress(recipient) : recipient,
      amount: input.amount,
      currency,
      treasuryAddress: mode === 'onchain' ? dep!.address! : null,
      chainId: mode === 'onchain' ? dep!.chainId : null,
      createdBy: input.createdBy,
    })
    .onConflictDoNothing()
    .returning();
  if (row) return row;
  const [again] = await db.select().from(treasuryWithdrawals).where(eq(treasuryWithdrawals.proposalId, input.proposalId)).limit(1);
  return again;
}

/** Called after the proposal queue marks a payout as settlement_pending. Reads the instruction data. */
export async function createFromExecution(
  exec: { id: string; proposalId: string; daoId: string; executionData: any },
  executorUserId: string,
  chain?: WithdrawalChain
): Promise<WithdrawalRow> {
  const d = exec.executionData || {};
  return createWithdrawal(
    {
      daoId: exec.daoId,
      proposalId: exec.proposalId,
      executionId: exec.id,
      recipient: String(d.recipient ?? d.walletAddress ?? d.to ?? ''),
      amount: String(d.amount ?? ''),
      currency: String(d.currency ?? d.asset ?? d.tokenSymbol ?? ''),
      createdBy: executorUserId,
    },
    chain
  );
}

// ---------------------------------------------------------------------------
// Ledger settlement

export async function settleLedger(
  input: { withdrawalId: string; daoId: string; userId: string; evidenceType: 'manual' | 'provider'; evidenceReference: string }
): Promise<WithdrawalRow> {
  const ref = String(input.evidenceReference || '').trim();
  if (!['manual', 'provider'].includes(input.evidenceType)) throw new WithdrawalError(400, 'evidenceType must be manual or provider', 'BAD_EVIDENCE');
  if (!ref || ref.length > 200) throw new WithdrawalError(400, 'evidenceReference (receipt or transaction id) is required', 'BAD_EVIDENCE');

  const w = await load(input.withdrawalId);
  if (w.daoId !== input.daoId) throw new WithdrawalError(404, 'Withdrawal not found', 'NOT_FOUND');
  if (w.settlementMode !== 'ledger') {
    throw new WithdrawalError(409, 'This withdrawal settles on chain and cannot be settled in the ledger.', 'WRONG_MODE');
  }
  const [live] = await db
    .select({ id: treasuryActivations.id })
    .from(treasuryActivations)
    .where(and(eq(treasuryActivations.daoId, w.daoId), eq(treasuryActivations.status, 'activated')))
    .limit(1);
  if (live && w.state !== 'settled') {
    throw new WithdrawalError(409, 'This DAO\'s treasury is live; payouts settle on chain, not in the ledger.', 'LIVE_ACTIVATED');
  }
  if (w.state === 'settled') {
    // Retrying with the same evidence is fine; different evidence is not.
    if (w.evidenceReference === ref) return w;
    throw new WithdrawalError(409, 'Already settled with different evidence', 'ALREADY_SETTLED');
  }
  if (w.state !== 'authorized') throw new WithdrawalError(409, `Withdrawal is ${w.state}`, 'BAD_STATE');

  const [member] = await db
    .select({ role: daoMemberships.role, isAdmin: daoMemberships.isAdmin, isElder: daoMemberships.isElder })
    .from(daoMemberships)
    .where(and(eq(daoMemberships.daoId, w.daoId), eq(daoMemberships.userId, input.userId), eq(daoMemberships.status, 'approved')))
    .limit(1);
  const authorised = member && (member.isAdmin || member.isElder || ['admin', 'elder', 'treasurer'].includes(String(member.role)));
  if (!authorised) throw new WithdrawalError(403, 'Only an elder, treasurer or admin can record a payout.', 'NOT_AUTHORISED');

  // The person recording the payout cannot be the one being paid.
  const [actor] = await db.select({ id: users.id, wallet: users.walletAddress, phone: users.phone }).from(users).where(eq(users.id, input.userId)).limit(1);
  if (actor && (w.recipient === actor.id || sameAddr(w.recipient, actor.wallet) || (actor.phone && w.recipient === actor.phone))) {
    throw new WithdrawalError(403, 'You cannot record a payout to yourself.', 'SELF_PAYOUT');
  }

  let updated: WithdrawalRow | null;
  try {
    // The same receipt cannot also prove a rotation payout or another withdrawal. The lock makes the
    // check and the write one step, so two requests with the same receipt cannot both pass.
    updated = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${'payout-ref:' + normalizeReference(ref)}))`);
      const owner = await findReferenceOwner(tx, ref, { withdrawal: w.id });
      if (owner) throw new WithdrawalError(409, 'That receipt is already used for another payout.', 'EVIDENCE_REUSED');
      const [row] = await tx
        .update(treasuryWithdrawals)
        .set({
          state: 'settled',
          confirmationStatus: 'pending', // closed when the person paid (or a second officer) confirms
          evidenceType: input.evidenceType,
          evidenceReference: ref,
          settledBy: input.userId,
          settledAt: new Date(),
          updatedAt: new Date(),
        })
        .where(and(eq(treasuryWithdrawals.id, w.id), inArray(treasuryWithdrawals.state, ['authorized'])))
        .returning();
      return row ?? null;
    });
  } catch (err: any) {
    if (isUnique(err)) throw new WithdrawalError(409, 'That receipt is already used for another withdrawal.', 'EVIDENCE_REUSED');
    throw err;
  }
  if (!updated) {
    const again = await load(w.id);
    if (again.state === 'settled' && again.evidenceReference === ref) return again;
    throw new WithdrawalError(409, 'Withdrawal changed while settling', 'CONFLICT');
  }
  await finalizeAccounting(w.id);
  return load(w.id);
}

// ---------------------------------------------------------------------------
// Accounting: safe to repeat

const OP_ORDER = ['settlement_pending', 'settled', 'accounting_pending', 'completed'];
/** Move an operation forward; if a concurrent run already got it there or further, carry on. */
async function advanceOperation(operationId: string, target: string, actor: string, details?: Record<string, unknown>) {
  const current = await financialOperationService.getOperation(operationId);
  if (OP_ORDER.indexOf(current.status) >= OP_ORDER.indexOf(target)) return;
  try {
    await financialOperationService.transitionOperation(operationId, target as any, { actor, ...(details ? { details } : {}) });
  } catch (err) {
    const after = await financialOperationService.getOperation(operationId);
    if (OP_ORDER.indexOf(after.status) < OP_ORDER.indexOf(target)) throw err;
  }
}

export async function finalizeAccounting(id: string): Promise<void> {
  const w = await load(id);
  if (!['settled', 'reconciled'].includes(w.state) || w.accountedAt || !w.operationId) return;

  const evidenceType = w.settlementMode === 'onchain' ? 'blockchain' : (w.evidenceType || 'manual');
  const evidenceReference = w.settlementMode === 'onchain' ? `${w.chainId}:${w.executionTxHash}` : w.evidenceReference;
  const actor = w.settledBy || 'system';

  await advanceOperation(w.operationId, 'settled', actor, { evidenceType, evidenceReference });

  const [vault] = await db.select({ id: vaults.id }).from(vaults).where(eq(vaults.daoId, w.daoId)).limit(1);
  if (!vault) throw new WithdrawalError(500, 'DAO has no vault record to account against', 'NO_VAULT');
  const hash = w.settlementMode === 'onchain' ? w.executionTxHash : null;
  // Vault transactions need a real user. A payout recorded by an officer uses that officer; an
  // on-chain one has no single actor in the database, so it uses the DAO's founder of record.
  let accountingUser = w.settledBy;
  if (!accountingUser) {
    const [d] = await db.select({ founderId: daos.founderId }).from(daos).where(eq(daos.id, w.daoId)).limit(1);
    accountingUser = d?.founderId ?? null;
  }
  if (!accountingUser) throw new WithdrawalError(500, 'No user to account the withdrawal against', 'NO_USER');
  // One booking per withdrawal, even when several workers finish it at the same moment: the lock
  // makes the check and the insert one step.
  const vt = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'withdrawal-booking:' + w.id}, 0))`);
    const [existing] = await tx
      .select({ id: vaultTransactions.id })
      .from(vaultTransactions)
      .where(sql`${vaultTransactions.metadata}->>'withdrawalId' = ${w.id}`)
      .limit(1);
    if (existing) return existing;
    const [created] = await tx
      .insert(vaultTransactions)
      .values({
        vaultId: vault.id,
        userId: accountingUser!,
        transactionType: 'withdrawal',
        tokenSymbol: w.currency,
        amount: String(w.amount),
        transactionHash: hash,
        blockNumber: w.executionBlock ?? null,
        status: 'completed',
        provider: w.settlementMode === 'onchain' ? 'chain' : (w.evidenceType || 'manual'),
        metadata: { withdrawalId: w.id, proposalId: w.proposalId, mode: w.settlementMode, evidenceReference, recipient: w.recipient },
      } as any)
      .returning({ id: vaultTransactions.id });
    return created;
  });

  await advanceOperation(w.operationId, 'accounting_pending', actor);
  await financialOperationService.linkRecord(w.operationId, 'vault_transaction', vt.id, actor).catch(() => undefined);
  await financialOperationService.linkRecord(w.operationId, 'proposal', w.proposalId, actor).catch(() => undefined);
  if (hash) await financialOperationService.linkRecord(w.operationId, 'blockchain_transaction', `${w.chainId}:${hash}`, actor).catch(() => undefined);
  await advanceOperation(w.operationId, 'completed', actor);

  // The internal proposal becomes executed only now that the money is settled.
  const now = new Date();
  await db
    .update(proposalExecutionQueue)
    .set({
      status: 'completed',
      externalReference: w.id,
      ...(hash ? { externalTxHash: hash } : {}),
      executionResult: { status: 'completed', withdrawalId: w.id, mode: w.settlementMode },
      errorMessage: null,
      updatedAt: now,
    })
    .where(and(
      eq(proposalExecutionQueue.proposalId, w.proposalId),
      sql`${proposalExecutionQueue.status} IN ('settlement_pending', 'submitted', 'failed', 'reconciliation_required')`
    ));
  await db
    .update(proposals)
    .set({ status: 'executed', executedAt: w.settledAt || w.reconciledAt || now, ...(hash ? { executionTxHash: hash } : {}), updatedAt: now })
    .where(eq(proposals.id, w.proposalId));

  await db.update(treasuryWithdrawals).set({ accountedAt: now, updatedAt: now }).where(eq(treasuryWithdrawals.id, w.id));
}

// ---------------------------------------------------------------------------
// On-chain: build exactly what the signer must propose

export async function paramsForProposal(withdrawalId: string, daoId: string, chain: WithdrawalChain = createEthersWithdrawalChain()) {
  const w = await load(withdrawalId);
  if (w.daoId !== daoId) throw new WithdrawalError(404, 'Withdrawal not found', 'NOT_FOUND');
  if (w.settlementMode !== 'onchain') throw new WithdrawalError(409, 'This withdrawal settles in the ledger, not on chain.', 'WRONG_MODE');
  if (w.state !== 'awaiting_chain') throw new WithdrawalError(409, `Withdrawal is ${w.state}; it cannot be proposed on chain now.`, 'BAD_STATE');
  return {
    recipient: w.recipient,
    amount: toUnits(String(w.amount), await treasuryDecimals(chain, w.treasuryAddress!)).toString(),
    amountKES: '0',
    reason: withdrawalReason(w.id),
    proposalType: 0,
    strategyId: '0',
  };
}

// ---------------------------------------------------------------------------
// On-chain: reconciliation. The chain decides; this only records what it says.

export async function reconcileWithdrawal(
  id: string,
  chain: WithdrawalChain = createEthersWithdrawalChain()
): Promise<WithdrawalRow> {
  let w = await load(id);
  if (w.settlementMode !== 'onchain') {
    if (['settled'].includes(w.state)) await finalizeAccounting(w.id);
    return load(id);
  }
  if (w.state === 'reconciled') {
    await finalizeAccounting(w.id);
    return load(id);
  }
  if (!WATCHED.includes(w.state)) return w;
  const treasury = w.treasuryAddress!;
  const decimals = await treasuryDecimals(chain, treasury);

  // 1. Find the chain proposal a signer created for this withdrawal.
  if (!w.onchainProposalId) {
    const previous = new Set(
      (w.history || []).map((h: any) => (h.onchainProposalId != null ? String(h.onchainProposalId) : null)).filter(Boolean) as string[]
    );
    const candidates = await db
      .select()
      .from(treasuryOnchainActions)
      .where(and(
        eq(treasuryOnchainActions.daoId, w.daoId),
        eq(treasuryOnchainActions.action, 'proposeWithdrawal'),
        inArray(treasuryOnchainActions.state, ['included', 'confirmed', 'reconciled']),
        sql`${treasuryOnchainActions.args}->>'reason' = ${withdrawalReason(w.id)}`,
        sql`${treasuryOnchainActions.proposalId} IS NOT NULL`
      ));
    for (const a of candidates) {
      if (!a.proposalId || previous.has(a.proposalId)) continue;
      const cp = await chain.readProposal(treasury, a.proposalId);
      // A proposal that differs from the approved instruction is never linked.
      if (!cp || !sameAddr(cp.recipient, w.recipient) || cp.amount !== toUnits(String(w.amount), decimals)) continue;
      if (cp.status === 3) continue;
      const linked = await move(w.id, ['awaiting_chain'], {
        state: 'proposed',
        onchainProposalId: a.proposalId,
        proposalTxHash: a.txHash,
        proposalBlock: a.blockNumber ?? null,
      }).catch((err) => {
        if (isUnique(err)) return null; // already linked to another withdrawal
        throw err;
      });
      if (linked) {
        w = linked;
        break;
      }
    }
    if (!w.onchainProposalId) return w;
  }

  // 2. Read the proposal as the chain has it now.
  const cp = await chain.readProposal(treasury, w.onchainProposalId!);
  if (!cp) {
    return (await move(w.id, WATCHED, { state: 'reconciliation_required', failureReason: 'On-chain proposal not found' })) ?? w;
  }
  if (!sameAddr(cp.recipient, w.recipient) || cp.amount !== toUnits(String(w.amount), decimals)) {
    return (await move(w.id, WATCHED, { state: 'reconciliation_required', failureReason: 'On-chain proposal differs from the approved instruction' })) ?? w;
  }

  if (cp.status === 2) return reconcileExecuted(w, cp, chain);

  // Not executed on chain. If we had already seen it execute, the chain moved backwards.
  if (['execution_included', 'confirmed'].includes(w.state)) {
    return (await move(w.id, ['execution_included', 'confirmed'], {
      state: 'reconciliation_required',
      failureReason: 'Chain no longer shows this proposal as executed',
    })) ?? w;
  }
  if (cp.status === 3) {
    return (await move(w.id, WATCHED, { state: 'cancelled', failureReason: 'Cancelled on chain' })) ?? w;
  }
  if (cp.stale || cp.expired) {
    return (await move(w.id, WATCHED, {
      state: 'expired',
      failureReason: cp.stale ? 'Signer set changed after the proposal' : 'Proposal expired before execution',
    })) ?? w;
  }
  const [submitted] = await db
    .select({ id: treasuryOnchainActions.id })
    .from(treasuryOnchainActions)
    .where(and(
      eq(treasuryOnchainActions.daoId, w.daoId),
      eq(treasuryOnchainActions.action, 'executeProposal'),
      eq(treasuryOnchainActions.proposalId, w.onchainProposalId!),
      inArray(treasuryOnchainActions.state, ['submitted', 'included']),
    ))
    .limit(1);
  return (await move(w.id, ['proposed', 'execution_submitted'], {
    state: submitted ? 'execution_submitted' : 'proposed',
    confirmations: cp.confirmations,
  })) ?? w;
}

async function reconcileExecuted(w: WithdrawalRow, cp: ChainProposal, chain: WithdrawalChain): Promise<WithdrawalRow> {
  const treasury = w.treasuryAddress!;
  const ex = await chain.findExecution(treasury, w.onchainProposalId!, Math.max(0, (w.proposalBlock ?? 0) - 1));
  if (!ex) {
    return (await move(w.id, WATCHED, { state: 'reconciliation_required', failureReason: 'Executed per contract but no execution event found' })) ?? w;
  }
  const head = await chain.blockNumber();
  const depth = Math.max(0, head - ex.blockNumber + 1);
  const seen = await move(w.id, ['proposed', 'execution_submitted', 'execution_included'], {
    state: 'execution_included',
    executionTxHash: ex.txHash.toLowerCase(),
    executionBlock: ex.blockNumber,
    confirmations: depth,
  });
  if (seen) w = seen;
  if (depth < confirmationDepth()) return w;

  const confirmed = await move(w.id, ['execution_included', 'confirmed'], { state: 'confirmed', confirmations: depth });
  if (confirmed) w = confirmed;
  if (w.state !== 'confirmed') return w;

  // Verify the money actually moved to the approved recipient before calling it reconciled.
  const receipt = await chain.getReceipt(ex.txHash);
  if (!receipt || receipt.status !== 1) {
    return (await move(w.id, ['confirmed'], { state: 'reconciliation_required', failureReason: 'Execution transaction did not succeed' })) ?? w;
  }
  const token = await chain.stablecoin(treasury);
  const gross = cp.amount;
  const floor = gross - (gross * MAX_FEE_BPS) / 10000n;
  const paid = receipt.logs.some((l) => {
    if (!sameAddr(l.address, token) || l.topics[0] !== TRANSFER_TOPIC || l.topics.length < 3) return false;
    const to = ethers.getAddress('0x' + l.topics[2].slice(26));
    const value = BigInt(l.data);
    return sameAddr(to, w.recipient) && value >= floor && value <= gross;
  });
  if (!paid) {
    return (await move(w.id, ['confirmed'], { state: 'reconciliation_required', failureReason: 'No matching token transfer to the recipient in the execution' })) ?? w;
  }
  const done = await move(w.id, ['confirmed'], { state: 'reconciled', reconciledAt: new Date(), failureReason: null });
  if (done) await finalizeAccounting(w.id);
  return load(w.id);
}

// ---------------------------------------------------------------------------
// Reopen after a failure, cancellation or expiry

export async function reopenWithdrawal(input: { withdrawalId: string; daoId: string; userId: string }): Promise<WithdrawalRow> {
  const w = await load(input.withdrawalId);
  if (w.daoId !== input.daoId) throw new WithdrawalError(404, 'Withdrawal not found', 'NOT_FOUND');
  if (w.settlementMode !== 'onchain') throw new WithdrawalError(409, 'Only on-chain withdrawals can be reopened.', 'WRONG_MODE');
  if (!REOPENABLE.includes(w.state)) throw new WithdrawalError(409, `Withdrawal is ${w.state}`, 'BAD_STATE');
  const [member] = await db
    .select({ role: daoMemberships.role, isAdmin: daoMemberships.isAdmin, isElder: daoMemberships.isElder })
    .from(daoMemberships)
    .where(and(eq(daoMemberships.daoId, w.daoId), eq(daoMemberships.userId, input.userId), eq(daoMemberships.status, 'approved')))
    .limit(1);
  if (!member || !(member.isAdmin || member.isElder || ['admin', 'elder', 'treasurer'].includes(String(member.role)))) {
    throw new WithdrawalError(403, 'Only an elder, treasurer or admin can reopen a withdrawal.', 'NOT_AUTHORISED');
  }
  const entry = {
    attempt: w.attempt,
    onchainProposalId: w.onchainProposalId,
    proposalTxHash: w.proposalTxHash,
    endedAs: w.state,
    reason: w.failureReason,
    at: new Date().toISOString(),
  };
  const row = await move(w.id, REOPENABLE, {
    state: 'awaiting_chain',
    onchainProposalId: null,
    proposalTxHash: null,
    proposalBlock: null,
    confirmations: 0,
    failureReason: null,
    attempt: w.attempt + 1,
    history: [...(w.history || []), entry],
  });
  if (!row) throw new WithdrawalError(409, 'Withdrawal changed concurrently', 'CONFLICT');
  return row;
}

// ---------------------------------------------------------------------------
// Worker and reads

export async function refreshOpenWithdrawals(
  opts: { daoId?: string; chain?: WithdrawalChain } = {}
): Promise<{ checked: number; errors: number }> {
  const chain = opts.chain ?? createEthersWithdrawalChain();
  const rows = await db
    .select({ id: treasuryWithdrawals.id })
    .from(treasuryWithdrawals)
    .where(and(
      opts.daoId ? eq(treasuryWithdrawals.daoId, opts.daoId) : sql`true`,
      sql`(${treasuryWithdrawals.state} IN ('awaiting_chain','proposed','execution_submitted','execution_included','confirmed')
           OR (${treasuryWithdrawals.state} IN ('settled','reconciled') AND ${treasuryWithdrawals.accountedAt} IS NULL))`
    ))
    .limit(200);
  let errors = 0;
  for (const r of rows) {
    try {
      await reconcileWithdrawal(r.id, chain);
    } catch {
      errors++; // one bad row must not stop the rest; it is retried on the next run
    }
  }
  return { checked: rows.length, errors };
}

export async function listWithdrawals(daoId: string): Promise<WithdrawalRow[]> {
  return db.select().from(treasuryWithdrawals).where(eq(treasuryWithdrawals.daoId, daoId)).orderBy(sql`${treasuryWithdrawals.createdAt} DESC`).limit(100);
}

export async function getWithdrawal(daoId: string, id: string): Promise<WithdrawalRow> {
  const w = await load(id);
  if (w.daoId !== daoId) throw new WithdrawalError(404, 'Withdrawal not found', 'NOT_FOUND');
  return w;
}
