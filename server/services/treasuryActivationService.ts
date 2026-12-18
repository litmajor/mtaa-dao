/**
 * Switching a treasury from ledger mode to live mode.
 *
 * The contract owns the switch: ACTIVATE_LIVE is an admin proposal that needs the signer quorum and
 * the long timelock, and it cannot be undone. This service does the things around it:
 *   - readiness: refuse to start while anything could be settled by both paths
 *   - the DAO's own vote, recorded and usable once (an app-level gate, like signer changes)
 *   - building the unsigned proposal for a signer's own wallet (never signed by the platform)
 *   - following the chain until the switch is confirmed, or noticing it happened without us
 *   - helping members fund the live treasury and recording their deposits
 *
 * The chain decides what mode a treasury is in. The database only records what the chain said.
 */
import { ethers } from 'ethers';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db';
import {
  daoMemberships,
  daoRotationCycles,
  daoTreasuryDeployments,
  daos,
  proposals,
  treasuryActivations,
  treasuryOnchainActions,
  treasuryWithdrawals,
  users,
  vaults,
  vaultTransactions,
} from '../../shared/schema';
import { displaySymbol } from './assetRegistry';
import { createEthersWithdrawalChain, type WithdrawalChain } from './treasuryWithdrawalService';
import { createEthersSignerChain, prepareSignerTx, type SignerChain } from './treasurySignerService';

export class ActivationError extends Error {
  constructor(public status: number, message: string, public code: string) {
    super(message);
    this.name = 'ActivationError';
  }
}

export type ActivationRow = typeof treasuryActivations.$inferSelect;

export const ACTIVATE_LIVE_ACTION = 5; // AdminAction.ACTIVATE_LIVE in ChamaTreasury.sol
export const GOVERNANCE_PROPOSAL_TYPE = 'treasury_activation';
const ROTATION_IN_FLIGHT = ['pending_manual_payout', 'pending_b2c_payout', 'pending_on_chain_confirmation'];
const OPEN = ['requested', 'proposed'] as const;
const confirmationDepth = () => Number(process.env.TREASURY_CONFIRMATIONS || 3);
const sameAddr = (a?: string | null, b?: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
const isUnique = (err: any) => err?.code === '23505' || err?.cause?.code === '23505';
export const activationText = (id: string) => `mtaadao:activation:${id}`;

// ---------------------------------------------------------------------------
// Chain reads

export interface ActivationChain extends WithdrawalChain {
  chainId(): Promise<number>;
  signers(treasury: string): Promise<string[]>;
  threshold(treasury: string): Promise<number>;
  tokenBalance(token: string, who: string): Promise<bigint>;
  allowance(token: string, owner: string, spender: string): Promise<bigint>;
}

export function createEthersActivationChain(): ActivationChain {
  const base = createEthersWithdrawalChain();
  let provider: ethers.JsonRpcProvider | null = null;
  const p = () => {
    if (!provider) {
      const rpc = process.env.CELO_RPC_URL;
      if (!rpc) throw new ActivationError(503, 'CELO_RPC_URL is not configured', 'CHAIN_UNAVAILABLE');
      provider = new ethers.JsonRpcProvider(rpc);
    }
    return provider;
  };
  const treasury = (a: string) =>
    new ethers.Contract(a, ['function getSigners() view returns (address[])', 'function requiredSignatures() view returns (uint256)'], p());
  const erc20 = (a: string) =>
    new ethers.Contract(a, ['function balanceOf(address) view returns (uint256)', 'function allowance(address,address) view returns (uint256)'], p());
  return {
    ...base,
    async chainId() {
      return Number((await p().getNetwork()).chainId);
    },
    async signers(t) {
      return (await treasury(t).getFunction('getSigners')()).map((s: string) => ethers.getAddress(s));
    },
    async threshold(t) {
      return Number(await treasury(t).getFunction('requiredSignatures')());
    },
    async tokenBalance(token, who) {
      return BigInt(await erc20(token).getFunction('balanceOf')(who));
    },
    async allowance(token, owner, spender) {
      return BigInt(await erc20(token).getFunction('allowance')(owner, spender));
    },
  };
}

// ---------------------------------------------------------------------------
// Readiness

export interface Blocker {
  code: string;
  message: string;
}
export interface Readiness {
  ready: boolean;
  blockers: Blocker[];
  warnings: Blocker[];
  details: Record<string, unknown>;
}

async function isOfficer(daoId: string, userId: string): Promise<boolean> {
  const [m] = await db
    .select({ role: daoMemberships.role, isAdmin: daoMemberships.isAdmin, isElder: daoMemberships.isElder })
    .from(daoMemberships)
    .where(and(eq(daoMemberships.daoId, daoId), eq(daoMemberships.userId, userId), eq(daoMemberships.status, 'approved')))
    .limit(1);
  return !!m && !!(m.isAdmin || m.isElder || ['admin', 'elder', 'treasurer'].includes(String(m.role)));
}

async function ledgerBalanceSnapshot(daoId: string): Promise<string> {
  const [v] = await db.select({ balance: vaults.balance, currency: vaults.currency }).from(vaults).where(eq(vaults.daoId, daoId)).limit(1);
  return v ? `${v.balance} ${v.currency}` : '0';
}

export async function checkReadiness(daoId: string, chain: ActivationChain = createEthersActivationChain()): Promise<Readiness> {
  const blockers: Blocker[] = [];
  const warnings: Blocker[] = [];
  const details: Record<string, unknown> = {};
  const add = (code: string, message: string) => blockers.push({ code, message });

  const [dao] = await db
    .select({ id: daos.id, daoType: daos.daoType, current: daos.currentRotationCycle, total: daos.totalRotationCycles })
    .from(daos).where(eq(daos.id, daoId)).limit(1);
  if (!dao) throw new ActivationError(404, 'DAO not found', 'NOT_FOUND');
  if (dao.daoType === 'merryGoRound') {
    // A ledger rotation must finish where it is: the live rotation starts fresh, so a half-run one cannot move across.
    const started = (dao.current ?? 0) > 0;
    const finished = dao.total != null && (dao.current ?? 0) >= dao.total;
    if (started && !finished) {
      add('ROTATION_IN_PROGRESS', `The ledger rotation is at cycle ${dao.current}${dao.total ? ` of ${dao.total}` : ''}. Finish it before going live.`);
    }
    // Every member must be able to contribute and be paid from their own wallet.
    const noWallet = await db
      .select({ name: users.username })
      .from(daoMemberships)
      .innerJoin(users, eq(users.id, daoMemberships.userId))
      .where(and(
        eq(daoMemberships.daoId, daoId), eq(daoMemberships.status, 'approved'),
        sql`(${users.walletAddress} IS NULL OR ${users.walletVerifiedAt} IS NULL)`
      ));
    if (noWallet.length) {
      add('MEMBER_NO_WALLET', `${noWallet.length} member(s) have no verified wallet: ${noWallet.slice(0, 5).map((m) => m.name ?? 'unnamed').join(', ')}${noWallet.length > 5 ? '…' : ''}.`);
      details.membersWithoutWallet = noWallet.length;
    }
  }

  const [dep] = await db.select().from(daoTreasuryDeployments).where(eq(daoTreasuryDeployments.daoId, daoId)).limit(1);
  if (!dep || dep.status !== 'deployed' || !dep.address || !dep.verifiedAt) {
    add('NO_TREASURY', 'This DAO has no verified on-chain treasury. Groups with fewer than 3 signers stay on ledger mode.');
    return { ready: false, blockers, warnings, details };
  }
  details.treasuryAddress = dep.address;
  details.chainId = dep.chainId;

  const actualChain = await chain.chainId();
  if (actualChain !== dep.chainId) {
    add('WRONG_CHAIN', `Connected to chain ${actualChain}, but the treasury is on ${dep.chainId}.`);
    return { ready: false, blockers, warnings, details };
  }

  const mode = await chain.treasuryMode(dep.address);
  details.chainMode = mode;
  if (mode === 'live_vault') add('ALREADY_LIVE', 'The treasury is already in live mode.');

  const signerAddrs = await chain.signers(dep.address);
  const threshold = await chain.threshold(dep.address);
  details.signers = signerAddrs.length;
  details.threshold = threshold;
  if (signerAddrs.length < 3) add('TOO_FEW_SIGNERS', 'Live mode needs at least 3 signers.');
  for (const addr of signerAddrs) {
    const [u] = await db
      .select({ id: users.id })
      .from(users)
      .innerJoin(daoMemberships, and(eq(daoMemberships.userId, users.id), eq(daoMemberships.daoId, daoId), eq(daoMemberships.status, 'approved')))
      .where(and(sql`lower(${users.walletAddress}) = ${addr.toLowerCase()}`, sql`${users.walletVerifiedAt} IS NOT NULL`))
      .limit(1);
    if (!u) add('SIGNER_NOT_MEMBER', `Signer ${addr} is not a verified wallet of an approved member of this DAO.`);
  }

  // Nothing may be left that the ledger path could still settle.
  const openLedger = await db
    .select({ id: treasuryWithdrawals.id })
    .from(treasuryWithdrawals)
    .where(and(eq(treasuryWithdrawals.daoId, daoId), eq(treasuryWithdrawals.settlementMode, 'ledger'), eq(treasuryWithdrawals.state, 'authorized')));
  if (openLedger.length) add('OPEN_LEDGER_PAYOUTS', `${openLedger.length} approved payout(s) are still waiting for a ledger settlement. Settle or cancel them first.`);
  details.openLedgerPayouts = openLedger.length;

  const stuck = await db
    .select({ id: treasuryWithdrawals.id })
    .from(treasuryWithdrawals)
    .where(and(eq(treasuryWithdrawals.daoId, daoId), eq(treasuryWithdrawals.state, 'reconciliation_required')));
  if (stuck.length) add('UNRECONCILED_PAYOUTS', `${stuck.length} payout(s) need reconciliation before the mode can change.`);

  const inFlight = await db
    .select({ id: daoRotationCycles.id })
    .from(daoRotationCycles)
    .where(and(eq(daoRotationCycles.daoId, daoId), inArray(daoRotationCycles.status, ROTATION_IN_FLIGHT)));
  if (inFlight.length) add('ROTATION_PAYOUT_IN_FLIGHT', `${inFlight.length} rotation payout(s) are still in flight.`);

  const balance = await ledgerBalanceSnapshot(daoId);
  details.ledgerBalance = balance;
  if (Number.parseFloat(balance) > 0) {
    warnings.push({
      code: 'OPENING_BALANCE',
      message: `The ledger shows ${balance}. The live treasury starts empty: members must deposit stablecoin into it. Ledger records do not move on chain.`,
    });
  }
  return { ready: blockers.length === 0, blockers, warnings, details };
}

// ---------------------------------------------------------------------------
// Request, prepare, follow

async function load(id: string): Promise<ActivationRow> {
  const [a] = await db.select().from(treasuryActivations).where(eq(treasuryActivations.id, id)).limit(1);
  if (!a) throw new ActivationError(404, 'Activation not found', 'NOT_FOUND');
  return a;
}

async function move(id: string, from: ActivationRow['status'][], patch: Partial<typeof treasuryActivations.$inferInsert>) {
  const [row] = await db
    .update(treasuryActivations)
    .set({ ...patch, updatedAt: new Date() })
    .where(and(eq(treasuryActivations.id, id), inArray(treasuryActivations.status, from)))
    .returning();
  return row ?? null;
}

export async function requestActivation(
  input: { daoId: string; userId: string; governanceProposalId: string },
  chain: ActivationChain = createEthersActivationChain()
): Promise<ActivationRow> {
  if (!(await isOfficer(input.daoId, input.userId))) {
    throw new ActivationError(403, 'Only an elder, treasurer or admin can request going live.', 'NOT_AUTHORISED');
  }
  // The DAO's own decision: a passed proposal made for this purpose, usable once.
  const [vote] = await db
    .select({ id: proposals.id, daoId: proposals.daoId, status: proposals.status, type: proposals.proposalType })
    .from(proposals)
    .where(eq(proposals.id, input.governanceProposalId))
    .limit(1);
  if (!vote || vote.daoId !== input.daoId) throw new ActivationError(404, 'Governance proposal not found for this DAO', 'VOTE_NOT_FOUND');
  if (vote.type !== GOVERNANCE_PROPOSAL_TYPE) {
    throw new ActivationError(400, `The proposal must be of type "${GOVERNANCE_PROPOSAL_TYPE}".`, 'WRONG_VOTE_TYPE');
  }
  if (!['passed', 'executed'].includes(String(vote.status))) {
    throw new ActivationError(409, 'The DAO has not approved going live yet.', 'VOTE_NOT_PASSED');
  }

  const readiness = await checkReadiness(input.daoId, chain);
  if (!readiness.ready) throw new ActivationError(409, readiness.blockers.map((b) => b.message).join(' '), 'NOT_READY');

  try {
    const [row] = await db
      .insert(treasuryActivations)
      .values({
        daoId: input.daoId,
        status: 'requested',
        requestedBy: input.userId,
        governanceProposalId: input.governanceProposalId,
        treasuryAddress: String(readiness.details.treasuryAddress),
        chainId: Number(readiness.details.chainId),
        readiness: readiness as unknown as Record<string, unknown>,
        ledgerBalanceSnapshot: String(readiness.details.ledgerBalance ?? '0'),
      })
      .returning();
    return row;
  } catch (err) {
    if (isUnique(err)) throw new ActivationError(409, 'An activation is already open or done for this DAO, or that vote was already used.', 'ALREADY_OPEN');
    throw err;
  }
}

export async function cancelActivation(input: { activationId: string; daoId: string; userId: string }): Promise<ActivationRow> {
  const a = await load(input.activationId);
  if (a.daoId !== input.daoId) throw new ActivationError(404, 'Activation not found', 'NOT_FOUND');
  if (!(await isOfficer(a.daoId, input.userId))) throw new ActivationError(403, 'Only an officer can cancel.', 'NOT_AUTHORISED');
  const row = await move(a.id, ['requested'], { status: 'cancelled', failureReason: 'Cancelled before a chain proposal was made' });
  if (!row) throw new ActivationError(409, `Activation is ${a.status}; once a chain proposal exists it is cancelled on chain.`, 'BAD_STATE');
  return row;
}

/** The unsigned transaction a signer sends from their own wallet. Re-checks readiness every time. */
export async function prepareActivation(
  input: { activationId: string; daoId: string; userId: string },
  chain: ActivationChain = createEthersActivationChain(),
  signerChain: SignerChain = createEthersSignerChain()
) {
  const a = await load(input.activationId);
  if (a.daoId !== input.daoId) throw new ActivationError(404, 'Activation not found', 'NOT_FOUND');
  if (a.status !== 'requested') throw new ActivationError(409, `Activation is ${a.status}`, 'BAD_STATE');
  const readiness = await checkReadiness(a.daoId, chain);
  if (!readiness.ready) throw new ActivationError(409, readiness.blockers.map((b) => b.message).join(' '), 'NOT_READY');
  return prepareSignerTx(
    { daoId: a.daoId, userId: input.userId, action: 'proposeAdmin', params: { action: ACTIVATE_LIVE_ACTION, text: activationText(a.id) } },
    signerChain
  );
}

/** Follow one activation against the chain. Never sends anything. */
export async function syncActivation(id: string, chain: ActivationChain = createEthersActivationChain()): Promise<ActivationRow> {
  let a = await load(id);
  if (!OPEN.includes(a.status as any)) return a;

  // 1. Link the chain proposal a signer made for this activation.
  if (!a.onchainProposalId) {
    const candidates = await db
      .select()
      .from(treasuryOnchainActions)
      .where(and(
        eq(treasuryOnchainActions.daoId, a.daoId),
        eq(treasuryOnchainActions.action, 'proposeAdmin'),
        inArray(treasuryOnchainActions.state, ['included', 'confirmed', 'reconciled']),
        sql`${treasuryOnchainActions.args}->>'action' = ${String(ACTIVATE_LIVE_ACTION)}`,
        sql`${treasuryOnchainActions.args}->>'text' = ${activationText(a.id)}`,
        sql`${treasuryOnchainActions.proposalId} IS NOT NULL`
      ));
    for (const c of candidates) {
      const cp = await chain.readProposal(a.treasuryAddress, c.proposalId!);
      if (!cp || cp.kind !== 1 || cp.status === 3) continue;
      try {
        const linked = await move(a.id, ['requested'], {
          status: 'proposed', onchainProposalId: c.proposalId, proposalTxHash: c.txHash, proposalBlock: c.blockNumber ?? null,
        });
        if (linked) { a = linked; break; }
      } catch (err) {
        if (!isUnique(err)) throw err;
      }
    }
  }

  // 2. The chain is authoritative about the mode, whatever path got it there.
  const mode = await chain.treasuryMode(a.treasuryAddress);
  if (mode === 'live_vault') return finishActivation(a, chain);

  if (a.onchainProposalId) {
    const cp = await chain.readProposal(a.treasuryAddress, a.onchainProposalId);
    if (!cp) return (await move(a.id, ['proposed'], { status: 'failed', failureReason: 'Chain proposal not found' })) ?? a;
    if (cp.status === 3) return (await move(a.id, ['proposed'], { status: 'failed', failureReason: 'Cancelled on chain' })) ?? a;
    if (cp.status !== 2 && (cp.stale || cp.expired)) {
      return (await move(a.id, ['proposed'], { status: 'failed', failureReason: cp.stale ? 'Signer set changed after the proposal' : 'Proposal expired' })) ?? a;
    }
  }
  return a;
}

async function finishActivation(a: ActivationRow, chain: ActivationChain): Promise<ActivationRow> {
  let txHash: string | null = null;
  let block: number | null = null;
  let outside = !a.onchainProposalId;
  if (a.onchainProposalId) {
    const ex = await chain.findExecution(a.treasuryAddress, a.onchainProposalId, Math.max(0, (a.proposalBlock ?? 0) - 1));
    if (ex) {
      txHash = ex.txHash.toLowerCase();
      block = ex.blockNumber;
      const depth = (await chain.blockNumber()) - ex.blockNumber + 1;
      if (depth < confirmationDepth()) return a; // seen, not deep enough yet
    } else {
      outside = true; // live, but not through the proposal we linked
    }
  }
  const row = await move(a.id, ['requested', 'proposed'], {
    status: 'activated', activationTxHash: txHash, activationBlock: block, activatedOutsidePlatform: outside,
    activatedAt: new Date(), failureReason: null,
  });
  if (!row) return load(a.id);
  if (outside) {
    // The ledger path must not keep settling in a live DAO. Anything still open there needs a person.
    await db
      .update(treasuryWithdrawals)
      .set({ state: 'reconciliation_required', failureReason: 'Treasury went live while this payout was open', updatedAt: new Date() })
      .where(and(eq(treasuryWithdrawals.daoId, a.daoId), eq(treasuryWithdrawals.settlementMode, 'ledger'), eq(treasuryWithdrawals.state, 'authorized')));
  }
  return row;
}

/**
 * A treasury can be switched by its signers without the platform flow. If the chain says live but no
 * activation was requested, record it, so the database and the chain agree.
 */
export async function detectOutOfBandActivation(daoId: string, chain: ActivationChain = createEthersActivationChain()): Promise<boolean> {
  const [dep] = await db.select().from(daoTreasuryDeployments).where(eq(daoTreasuryDeployments.daoId, daoId)).limit(1);
  if (!dep || dep.status !== 'deployed' || !dep.address) return false;
  if ((await chain.treasuryMode(dep.address)) !== 'live_vault') return false;
  const [done] = await db.select({ id: treasuryActivations.id }).from(treasuryActivations)
    .where(and(eq(treasuryActivations.daoId, daoId), eq(treasuryActivations.status, 'activated'))).limit(1);
  if (done) return false;
  const open = await db.select().from(treasuryActivations).where(and(eq(treasuryActivations.daoId, daoId), inArray(treasuryActivations.status, [...OPEN])));
  if (open.length) {
    await syncActivation(open[0].id, chain);
    return true;
  }
  // No request exists: the vote row is required by the table, so only flag the open ledger payouts.
  await db
    .update(treasuryWithdrawals)
    .set({ state: 'reconciliation_required', failureReason: 'Treasury went live while this payout was open', updatedAt: new Date() })
    .where(and(eq(treasuryWithdrawals.daoId, daoId), eq(treasuryWithdrawals.settlementMode, 'ledger'), eq(treasuryWithdrawals.state, 'authorized')));
  return true;
}

export async function refreshOpenActivations(opts: { daoId?: string; chain?: ActivationChain } = {}): Promise<{ checked: number; errors: number }> {
  const chain = opts.chain ?? createEthersActivationChain();
  const rows = await db
    .select({ id: treasuryActivations.id })
    .from(treasuryActivations)
    .where(and(inArray(treasuryActivations.status, [...OPEN]), opts.daoId ? eq(treasuryActivations.daoId, opts.daoId) : sql`true`))
    .limit(100);
  let errors = 0;
  for (const r of rows) {
    try { await syncActivation(r.id, chain); } catch { errors++; }
  }
  return { checked: rows.length, errors };
}

export async function listActivations(daoId: string): Promise<ActivationRow[]> {
  return db.select().from(treasuryActivations).where(eq(treasuryActivations.daoId, daoId)).orderBy(sql`${treasuryActivations.createdAt} DESC`).limit(20);
}

// ---------------------------------------------------------------------------
// Funding a live treasury: a member's own wallet deposits stablecoin. Members can get stablecoin
// into that wallet through the existing self-custody ramp; the platform never holds it.

const ERC20_IFACE = new ethers.Interface(['function approve(address spender, uint256 amount) returns (bool)']);
const TREASURY_IFACE = new ethers.Interface([
  'function deposit(uint256 amount)',
  'event ContributionDeposited(address indexed member, uint256 amount, uint256 timestamp)',
]);

async function memberWallet(daoId: string, userId: string): Promise<string> {
  const [m] = await db.select({ id: daoMemberships.id }).from(daoMemberships)
    .where(and(eq(daoMemberships.daoId, daoId), eq(daoMemberships.userId, userId), eq(daoMemberships.status, 'approved'))).limit(1);
  if (!m) throw new ActivationError(404, 'DAO not found', 'NOT_FOUND');
  const [u] = await db.select({ wallet: users.walletAddress, verifiedAt: users.walletVerifiedAt }).from(users).where(eq(users.id, userId)).limit(1);
  if (!u?.wallet || !u.verifiedAt || !ethers.isAddress(u.wallet)) {
    throw new ActivationError(403, 'Register and verify your wallet before depositing.', 'WALLET_NOT_VERIFIED');
  }
  return ethers.getAddress(u.wallet);
}

async function liveTreasury(daoId: string, chain: ActivationChain) {
  const [dep] = await db.select().from(daoTreasuryDeployments).where(eq(daoTreasuryDeployments.daoId, daoId)).limit(1);
  if (!dep || dep.status !== 'deployed' || !dep.address) throw new ActivationError(409, 'This DAO has no on-chain treasury.', 'NO_TREASURY');
  if ((await chain.chainId()) !== dep.chainId) throw new ActivationError(503, 'Wrong chain', 'WRONG_CHAIN');
  if ((await chain.treasuryMode(dep.address)) !== 'live_vault') {
    throw new ActivationError(409, 'The treasury is not live yet; deposits open after going live.', 'NOT_LIVE');
  }
  return dep;
}

export async function prepareDeposit(
  input: { daoId: string; userId: string; amount: string },
  chain: ActivationChain = createEthersActivationChain()
) {
  const wallet = await memberWallet(input.daoId, input.userId);
  const dep = await liveTreasury(input.daoId, chain);
  const token = await chain.stablecoin(dep.address!);
  const decimals = await chain.tokenDecimals(token);
  let units: bigint;
  try {
    units = ethers.parseUnits(String(input.amount), decimals);
  } catch {
    throw new ActivationError(400, `amount must be a decimal number with at most ${decimals} decimal places`, 'BAD_AMOUNT');
  }
  if (units <= 0n) throw new ActivationError(400, 'amount must be greater than zero', 'BAD_AMOUNT');
  const balance = await chain.tokenBalance(token, wallet);
  if (balance < units) {
    throw new ActivationError(409, 'Your wallet does not hold enough stablecoin for this deposit.', 'INSUFFICIENT_BALANCE');
  }
  const transactions: Array<{ step: string; to: string; data: string; value: string }> = [];
  if ((await chain.allowance(token, wallet, dep.address!)) < units) {
    transactions.push({ step: 'approve', to: token, data: ERC20_IFACE.encodeFunctionData('approve', [dep.address!, units]), value: '0x0' });
  }
  transactions.push({ step: 'deposit', to: dep.address!, data: TREASURY_IFACE.encodeFunctionData('deposit', [units]), value: '0x0' });
  return { chainId: dep.chainId, from: wallet, transactions };
}

/** Verify a member's deposit on chain and book it once. */
export async function recordDeposit(
  input: { daoId: string; userId: string; txHash: string },
  chain: ActivationChain = createEthersActivationChain()
) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(input.txHash)) throw new ActivationError(400, 'Invalid transaction hash', 'BAD_HASH');
  const wallet = await memberWallet(input.daoId, input.userId);
  const dep = await liveTreasury(input.daoId, chain);
  const receipt = await chain.getReceipt(input.txHash);
  if (!receipt) throw new ActivationError(404, 'Transaction not found yet', 'TX_NOT_FOUND');
  if (receipt.status !== 1) throw new ActivationError(409, 'That transaction failed on chain.', 'TX_FAILED');
  if (receipt.confirmations < confirmationDepth()) throw new ActivationError(409, 'Wait for more confirmations, then record again.', 'TOO_EARLY');
  const topic = TREASURY_IFACE.getEvent('ContributionDeposited')!.topicHash;
  let amount: bigint | null = null;
  for (const l of receipt.logs) {
    if (!sameAddr(l.address, dep.address) || l.topics[0] !== topic) continue;
    const parsed = TREASURY_IFACE.parseLog({ topics: l.topics, data: l.data });
    if (parsed && sameAddr(parsed.args.member, wallet)) amount = BigInt(parsed.args.amount);
  }
  if (amount === null) throw new ActivationError(422, 'No deposit by your wallet to this treasury in that transaction.', 'NO_DEPOSIT');

  const token = await chain.stablecoin(dep.address!);
  const decimals = await chain.tokenDecimals(token);
  const symbol = displaySymbol(token);
  const [vault] = await db.select({ id: vaults.id }).from(vaults).where(eq(vaults.daoId, input.daoId)).limit(1);
  if (!vault) throw new ActivationError(500, 'DAO has no vault record', 'NO_VAULT');
  const hash = input.txHash.toLowerCase();
  const [row] = await db
    .insert(vaultTransactions)
    .values({
      vaultId: vault.id, userId: input.userId, transactionType: 'deposit', tokenSymbol: symbol === 'USDM' ? 'cUSD' : symbol,
      amount: ethers.formatUnits(amount, decimals), transactionHash: hash, blockNumber: receipt.blockNumber, status: 'completed',
      provider: 'chain', metadata: { chainId: dep.chainId, treasury: dep.address, wallet },
    } as any)
    .onConflictDoNothing()
    .returning({ id: vaultTransactions.id });
  return { recorded: !!row, amount: ethers.formatUnits(amount, decimals), transactionHash: hash };
}

/** True once the DAO's treasury has been confirmed live. Ledger paths use it to stop settling. */
export async function isLiveActivated(daoId: string): Promise<boolean> {
  const [a] = await db.select({ id: treasuryActivations.id }).from(treasuryActivations)
    .where(and(eq(treasuryActivations.daoId, daoId), eq(treasuryActivations.status, 'activated'))).limit(1);
  return !!a;
}
