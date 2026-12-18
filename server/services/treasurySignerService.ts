import { ethers } from 'ethers';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../db';
import { daoTreasuryDeployments, treasuryOnchainActions, users } from '../../shared/schema';
import { Logger } from '../utils/logger';

/**
 * Non-custodial signer flow.
 *
 * The backend never holds a key that can approve, execute or cancel a treasury action. It
 *  1. builds the transaction a signer must send (prepare),
 *  2. checks, from the chain, that the signer's verified wallet really is a signer, and
 *  3. after the signer sends it from their own wallet, verifies the transaction against the chain
 *     and records it (record). Nothing the client says about a transaction is trusted.
 */
const logger = new Logger('treasury-signer');

const SIGNER_ABI = [
  'function proposeWithdrawal(address recipient, uint256 amount, uint256 amountKES, string reason, uint8 proposalType, uint256 strategyId) returns (uint256)',
  'function proposeAdmin(uint8 action, address target, address target2, uint256 a, uint256 b, uint256 c, string text) returns (uint256)',
  'function confirmProposal(uint256 proposalId)',
  'function revokeConfirmation(uint256 proposalId)',
  'function executeProposal(uint256 proposalId)',
  'function cancelProposal(uint256 proposalId)',
  'function emergencyPause()',
  'event ProposalCreated(uint256 indexed proposalId, uint8 proposalType, address indexed proposedBy, address indexed recipient, uint256 amount, uint256 executableAfter)',
  'event AdminProposalCreated(uint256 indexed proposalId, uint8 action, address indexed proposedBy, address target, address target2, uint256 a, uint256 b, uint256 c)',
  'event ProposalConfirmed(uint256 indexed proposalId, address indexed confirmedBy, uint256 totalConfirmations)',
  'event ProposalExecuted(uint256 indexed proposalId, address indexed executedBy, address indexed recipient, uint256 amount)',
  'event ProposalCancelled(uint256 indexed proposalId, address indexed cancelledBy)',
  'event CancelVoted(uint256 indexed proposalId, address indexed voter, uint256 votes)',
  'event ConfirmationRevoked(uint256 indexed proposalId, address indexed revokedBy)',
  'event PausedUntil(uint256 until, address indexed by)',
] as const;
const IFACE = new ethers.Interface(SIGNER_ABI);

export const SIGNER_ACTIONS = [
  'proposeWithdrawal',
  'proposeAdmin',
  'confirmProposal',
  'revokeConfirmation',
  'executeProposal',
  'cancelProposal',
  'emergencyPause',
] as const;
export type SignerAction = (typeof SIGNER_ACTIONS)[number];

export class SignerFlowError extends Error {
  constructor(public status: number, message: string, public code: string) {
    super(message);
  }
}

export interface ChainTx {
  from: string;
  to: string | null;
  data: string;
}
export interface ChainReceipt {
  status: number;
  blockNumber: number;
  confirmations: number;
  logs: { address: string; topics: string[]; data: string }[];
}

export interface SignerChain {
  chainId(): Promise<number>;
  readSigners(treasury: string): Promise<string[]>;
  getTransaction(hash: string): Promise<ChainTx | null>;
  getReceipt(hash: string): Promise<ChainReceipt | null>;
  /** eth_call from the signer's wallet. ok=false carries the revert reason. */
  simulate(from: string, to: string, data: string): Promise<{ ok: boolean; reason?: string }>;
}

export function createEthersSignerChain(): SignerChain {
  let provider: ethers.JsonRpcProvider | null = null;
  const p = () => {
    if (!provider) {
      const rpc = process.env.CELO_RPC_URL;
      if (!rpc) throw new SignerFlowError(503, 'CELO_RPC_URL is not configured', 'CHAIN_UNAVAILABLE');
      provider = new ethers.JsonRpcProvider(rpc);
    }
    return provider;
  };
  return {
    async chainId() {
      return Number((await p().getNetwork()).chainId);
    },
    async readSigners(treasury) {
      const c = new ethers.Contract(treasury, ['function getSigners() view returns (address[])'], p());
      return ((await c.getFunction('getSigners')()) as string[]).map((a) => ethers.getAddress(a));
    },
    async getTransaction(hash) {
      const tx = await p().getTransaction(hash);
      return tx ? { from: tx.from, to: tx.to, data: tx.data } : null;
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
    async simulate(from, to, data) {
      try {
        await p().call({ from, to, data });
        return { ok: true };
      } catch (err: any) {
        const reason = String(err?.revert?.name || err?.reason || err?.shortMessage || err?.message || 'reverted');
        // Only a real revert is a refusal; network trouble must not block the signer.
        if (err?.code === 'CALL_EXCEPTION') return { ok: false, reason };
        return { ok: true };
      }
    },
  };
}

const confirmationDepth = () => Number(process.env.TREASURY_CONFIRMATIONS || 3);
const sameAddr = (a?: string | null, b?: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

// ---------------------------------------------------------------------------

interface Context {
  daoId: string;
  userId: string;
  treasury: string;
  chainId: number;
  wallet: string;
}

/** The deployed treasury for a DAO, and the caller's verified wallet. */
async function loadContext(daoId: string, userId: string, chain: SignerChain): Promise<Context> {
  const [dep] = await db
    .select()
    .from(daoTreasuryDeployments)
    .where(eq(daoTreasuryDeployments.daoId, daoId))
    .limit(1);
  if (!dep || dep.status !== 'deployed' || !dep.address || !dep.verifiedAt) {
    throw new SignerFlowError(409, 'This DAO has no verified on-chain treasury yet.', 'TREASURY_NOT_DEPLOYED');
  }
  const [user] = await db
    .select({ wallet: users.walletAddress, verifiedAt: users.walletVerifiedAt })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!user?.wallet || !user.verifiedAt || !ethers.isAddress(user.wallet)) {
    throw new SignerFlowError(403, 'Register and verify your wallet before signing treasury actions.', 'WALLET_NOT_VERIFIED');
  }
  const actualChain = await chain.chainId();
  if (actualChain !== dep.chainId) {
    throw new SignerFlowError(503, `Connected to chain ${actualChain}, treasury is on ${dep.chainId}.`, 'WRONG_CHAIN');
  }
  const signers = await chain.readSigners(dep.address);
  const wallet = ethers.getAddress(user.wallet);
  if (!signers.some((s) => sameAddr(s, wallet))) {
    throw new SignerFlowError(403, 'Your verified wallet is not a signer on this treasury.', 'NOT_A_SIGNER');
  }
  return { daoId, userId, treasury: ethers.getAddress(dep.address), chainId: dep.chainId, wallet };
}

function encode(action: SignerAction, p: Record<string, any>): string {
  const bn = (v: any, name: string) => {
    try {
      const x = BigInt(v);
      if (x < 0n) throw new Error('negative');
      return x;
    } catch {
      throw new SignerFlowError(400, `${name} must be a non-negative integer`, 'BAD_PARAMS');
    }
  };
  const addr = (v: any, name: string) => {
    if (typeof v !== 'string' || !ethers.isAddress(v)) throw new SignerFlowError(400, `${name} must be an address`, 'BAD_PARAMS');
    return ethers.getAddress(v);
  };
  switch (action) {
    case 'proposeWithdrawal':
      return IFACE.encodeFunctionData('proposeWithdrawal', [
        addr(p.recipient, 'recipient'),
        bn(p.amount, 'amount'),
        bn(p.amountKES ?? 0, 'amountKES'),
        String(p.reason ?? ''),
        Number(p.proposalType ?? 0),
        bn(p.strategyId ?? 0, 'strategyId'),
      ]);
    case 'proposeAdmin':
      return IFACE.encodeFunctionData('proposeAdmin', [
        Number(p.action),
        p.target ? addr(p.target, 'target') : ethers.ZeroAddress,
        p.target2 ? addr(p.target2, 'target2') : ethers.ZeroAddress,
        bn(p.a ?? 0, 'a'),
        bn(p.b ?? 0, 'b'),
        bn(p.c ?? 0, 'c'),
        String(p.text ?? ''),
      ]);
    case 'emergencyPause':
      return IFACE.encodeFunctionData('emergencyPause', []);
    default:
      return IFACE.encodeFunctionData(action, [bn(p.proposalId, 'proposalId')]);
  }
}

export interface PreparedTx {
  chainId: number;
  from: string;
  to: string;
  data: string;
  value: '0x0';
  note: string;
}

export async function prepareSignerTx(
  input: { daoId: string; userId: string; action: string; params: Record<string, any> },
  chain: SignerChain = createEthersSignerChain(),
  withdrawalChain?: import('./treasuryWithdrawalService').WithdrawalChain
): Promise<PreparedTx> {
  if (!(SIGNER_ACTIONS as readonly string[]).includes(input.action)) {
    throw new SignerFlowError(400, `Unsupported action. Use one of: ${SIGNER_ACTIONS.join(', ')}`, 'BAD_ACTION');
  }
  const ctx = await loadContext(input.daoId, input.userId, chain);
  let params = input.params || {};
  if (input.action === 'proposeWithdrawal') {
    // App-level policy: a withdrawal proposal is built only from an approved instruction. The
    // recipient, amount and reason come from that record, never from the request. (The contract
    // itself lets any signer propose; this keeps the platform's own flow tied to DAO decisions.)
    if (!params.withdrawalId) {
      throw new SignerFlowError(400, 'withdrawalId is required: propose from an approved withdrawal.', 'BAD_PARAMS');
    }
    const { paramsForProposal, WithdrawalError } = await import('./treasuryWithdrawalService');
    try {
      params = await paramsForProposal(String(params.withdrawalId), input.daoId, withdrawalChain);
    } catch (err) {
      if (err instanceof WithdrawalError) throw new SignerFlowError(err.status, err.message, err.code);
      throw err;
    }
  }
  const data = encode(input.action as SignerAction, params);
  const sim = await chain.simulate(ctx.wallet, ctx.treasury, data);
  if (!sim.ok) {
    throw new SignerFlowError(409, `The treasury would reject this: ${sim.reason}`, 'WOULD_REVERT');
  }
  return {
    chainId: ctx.chainId,
    from: ctx.wallet,
    to: ctx.treasury,
    data,
    value: '0x0',
    note: 'Send this from your own wallet, then submit the transaction hash. MtaaDAO cannot sign it for you.',
  };
}

// ---------------------------------------------------------------------------

type Decoded = { action: SignerAction; args: Record<string, string>; proposalId: string | null };

function decodeCall(data: string): { name: SignerAction; args: ethers.Result } {
  let parsed: ethers.TransactionDescription | null = null;
  try {
    parsed = IFACE.parseTransaction({ data });
  } catch {
    parsed = null;
  }
  if (!parsed || !(SIGNER_ACTIONS as readonly string[]).includes(parsed.name)) {
    throw new SignerFlowError(400, 'That transaction is not a signer action on this treasury.', 'NOT_A_SIGNER_ACTION');
  }
  return { name: parsed.name as SignerAction, args: parsed.args };
}

function describe(name: SignerAction, args: ethers.Result, logs: ChainReceipt['logs'], treasury: string): Decoded {
  const out: Record<string, string> = {};
  const fragment = IFACE.getFunction(name)!;
  fragment.inputs.forEach((inp, i) => (out[inp.name] = String(args[i])));
  let proposalId: string | null = fragment.inputs.some((i) => i.name === 'proposalId') ? String(args[0]) : null;
  if (name === 'proposeWithdrawal' || name === 'proposeAdmin') {
    // The new proposal's id comes from the chain's own event, never from the client.
    for (const log of logs) {
      if (!sameAddr(log.address, treasury)) continue;
      try {
        const ev = IFACE.parseLog({ topics: log.topics, data: log.data });
        if (ev && (ev.name === 'ProposalCreated' || ev.name === 'AdminProposalCreated')) {
          proposalId = String(ev.args[0]);
          break;
        }
      } catch {
        /* not ours */
      }
    }
  }
  return { action: name, args: out, proposalId };
}

export type ActionRow = typeof treasuryOnchainActions.$inferSelect;

/**
 * Verify a transaction the signer sent and record it. Idempotent on the transaction hash.
 */
export async function recordSignerTx(
  input: { daoId: string; userId: string; txHash: string },
  chain: SignerChain = createEthersSignerChain()
): Promise<ActionRow> {
  if (!ethers.isHexString(input.txHash, 32)) throw new SignerFlowError(400, 'Invalid transaction hash', 'BAD_HASH');
  const ctx = await loadContext(input.daoId, input.userId, chain);
  const hash = input.txHash.toLowerCase();

  const [existing] = await db
    .select()
    .from(treasuryOnchainActions)
    .where(and(eq(treasuryOnchainActions.chainId, ctx.chainId), eq(treasuryOnchainActions.txHash, hash)))
    .limit(1);
  if (existing) {
    if (existing.daoId !== ctx.daoId) throw new SignerFlowError(409, 'This transaction belongs to another DAO.', 'TX_OTHER_DAO');
    return refreshAction(existing.id, chain);
  }

  const tx = await chain.getTransaction(hash);
  if (!tx) throw new SignerFlowError(404, 'Transaction not found on chain yet. Try again shortly.', 'TX_NOT_FOUND');
  if (!sameAddr(tx.to, ctx.treasury)) throw new SignerFlowError(400, 'Transaction is not addressed to this DAO\'s treasury.', 'WRONG_TARGET');
  if (!sameAddr(tx.from, ctx.wallet)) throw new SignerFlowError(403, 'Transaction was not sent from your verified wallet.', 'WRONG_SENDER');
  const { name, args } = decodeCall(tx.data);

  const receipt = await chain.getReceipt(hash);
  let state: ActionRow['state'] = 'submitted';
  let failure: string | null = null;
  let decoded: Decoded = describe(name, args, [], ctx.treasury);
  if (receipt) {
    if (receipt.status !== 1) {
      state = 'failed';
      failure = 'transaction reverted on chain';
    } else {
      state = receipt.confirmations >= confirmationDepth() ? 'confirmed' : 'included';
      decoded = describe(name, args, receipt.logs, ctx.treasury);
    }
  }

  const [row] = await db
    .insert(treasuryOnchainActions)
    .values({
      daoId: ctx.daoId,
      userId: ctx.userId,
      chainId: ctx.chainId,
      treasuryAddress: ctx.treasury,
      txHash: hash,
      fromAddress: ctx.wallet,
      action: decoded.action,
      proposalId: decoded.proposalId,
      args: decoded.args,
      state,
      blockNumber: receipt?.blockNumber ?? null,
      confirmations: receipt?.confirmations ?? 0,
      failureReason: failure,
    })
    .onConflictDoNothing()
    .returning();
  if (!row) {
    const [again] = await db
      .select()
      .from(treasuryOnchainActions)
      .where(and(eq(treasuryOnchainActions.chainId, ctx.chainId), eq(treasuryOnchainActions.txHash, hash)))
      .limit(1);
    return again;
  }
  void syncWithdrawals(ctx.daoId);
  return row;
}

/** Let the withdrawal records catch up with a newly recorded signer action. Failures are retried by the worker. */
async function syncWithdrawals(daoId: string): Promise<void> {
  try {
    const { refreshOpenWithdrawals } = await import('./treasuryWithdrawalService');
    await refreshOpenWithdrawals({ daoId });
  } catch {
    /* the worker repeats this */
  }
}

/** Move a recorded action forward from what the chain says now. A reverted or missing tx is never "confirmed". */
export async function refreshAction(id: string, chain: SignerChain = createEthersSignerChain()): Promise<ActionRow> {
  const [row] = await db.select().from(treasuryOnchainActions).where(eq(treasuryOnchainActions.id, id)).limit(1);
  if (!row || row.state === 'failed' || row.state === 'confirmed' || row.state === 'reconciled') return row;

  const receipt = await chain.getReceipt(row.txHash);
  if (!receipt) return row; // still pending, or dropped: stays submitted
  let patch: Partial<ActionRow>;
  if (receipt.status !== 1) {
    patch = { state: 'failed', failureReason: 'transaction reverted on chain', blockNumber: receipt.blockNumber };
  } else {
    const tx = await chain.getTransaction(row.txHash);
    let proposalId = row.proposalId;
    let args = row.args as any;
    if (tx && !proposalId) {
      try {
        const { name, args: a } = decodeCall(tx.data);
        const d = describe(name, a, receipt.logs, row.treasuryAddress);
        proposalId = d.proposalId;
        args = d.args;
      } catch {
        /* keep as is */
      }
    }
    patch = {
      state: receipt.confirmations >= confirmationDepth() ? 'confirmed' : 'included',
      confirmations: receipt.confirmations,
      blockNumber: receipt.blockNumber,
      proposalId,
      args,
    };
  }
  const [updated] = await db
    .update(treasuryOnchainActions)
    .set({ ...patch, updatedAt: new Date() } as any)
    .where(eq(treasuryOnchainActions.id, id))
    .returning();
  return updated;
}

/** Periodic: advance every action that is not final. */
export async function refreshOpenActions(chain?: SignerChain): Promise<number> {
  const open = await db
    .select({ id: treasuryOnchainActions.id })
    .from(treasuryOnchainActions)
    .where(inArray(treasuryOnchainActions.state, ['submitted', 'included']));
  for (const { id } of open) {
    await refreshAction(id, chain).catch((err) => logger.warn(`refresh ${id} failed: ${String(err?.message || err)}`));
  }
  return open.length;
}

export async function listActions(daoId: string, limit = 50): Promise<ActionRow[]> {
  return db
    .select()
    .from(treasuryOnchainActions)
    .where(eq(treasuryOnchainActions.daoId, daoId))
    .orderBy(desc(treasuryOnchainActions.createdAt))
    .limit(Math.min(limit, 200));
}
