/**
 * Live (on-chain) rotation, as the platform sees it. The rotation module is the authority: this service reads its
 * events once they have settled, keeps a record, mirrors the cycle counters the rest of the app already uses,
 * and applies the DAO's consequences for missed contributions. It never signs anything and never moves money.
 *
 *   plan(daoId)        the rotation the signers would be asked to approve (order, amounts, timing), from the DAO's members
 *   state(daoId)       the module's current state for the DAO's treasury, read from the chain
 *   sync(daoId)        index new module events (safe blocks only) and apply their effects; safe to repeat
 *   prepare(...)       an unsigned module call for the caller's own wallet, after checking it on chain
 */
import { verifiedDecimals } from './assetRegistry';
import { ethers } from 'ethers';
import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '../db';
import {
  daoMemberStanding, daoMemberships, daoTreasuryDeployments, daos, rotationLiveCursors, rotationLiveEvents, users,
} from '../../shared/schema';
import { applySkips, consumeSkips, recordMiss } from './memberStandingService';

export class LiveRotationError extends Error {
  constructor(public status: number, message: string, public code: string) {
    super(message);
    this.name = 'LiveRotationError';
  }
}

/** Blocks an event must be buried under before the platform acts on it. */
export const ROTATION_CONFIRMATIONS = Number(process.env.ROTATION_CONFIRMATIONS || 3);
export const DEFAULT_MINIMUM_BPS = 7500;
const FREQUENCY_SECONDS: Record<string, number> = { weekly: 7 * 86400, monthly: 30 * 86400, quarterly: 90 * 86400 };

export const MODULE_ABI = [
  'function proposeSetup(address treasury, (address[] order, uint256 contribution, uint16 minimumBps, uint64 cycleSeconds, uint64 startAt) s) returns (uint256)',
  'function proposeReplaceMember(address treasury, address oldWallet, address newWallet) returns (uint256)',
  'function proposeCancel(address treasury) returns (uint256)',
  'function confirmAction(uint256 id)',
  'function claimContribution(address treasury, address member)',
  'function requestPayout(address treasury) returns (uint256)',
  'function releasePayout(address treasury, uint256 cycle)',
  'function syncPayout(address treasury, uint256 cycle)',
  'function rotations(address) view returns (bool active, bool completed, uint256 members, uint256 contribution, uint16 minimumBps, uint64 cycleSeconds, uint64 startedAt, uint256 currentCycle)',
  'function getOrder(address treasury) view returns (address[])',
  'function pool(address, uint256) view returns (uint256)',
  'function paidCount(address, uint256) view returns (uint256)',
  'function closed(address, uint256) view returns (bool)',
  'function distributed(address, uint256) view returns (bool)',
  'function payoutProposal(address, uint256) view returns (uint256)',
  'function missedCount(address, address) view returns (uint256)',
  'function creditOf(address treasury, address member) view returns (uint256)',
  'function hasPaid(address treasury, uint256 cycle, address member) view returns (bool)',
  'function actionCount() view returns (uint256)',
  'function getAction(uint256 id) view returns (uint8 kind, address treasury, uint256 epoch, uint256 required, uint256 confirmations, bool isExecuted, address a, address b)',
  'event ActionProposed(uint256 indexed id, address indexed treasury, uint8 kind, address indexed by)',
  'event ActionConfirmed(uint256 indexed id, address indexed by, uint256 confirmations)',
  'event ActionExecuted(uint256 indexed id, address indexed treasury, uint8 kind)',
  'event RotationStarted(address indexed treasury, uint256 members, uint256 contribution, uint64 cycleSeconds, uint64 startedAt)',
  'event MemberReplaced(address indexed treasury, uint256 position, address oldWallet, address newWallet)',
  'event ContributionClaimed(address indexed treasury, uint256 indexed cycle, address indexed member, uint256 amount)',
  'event PayoutRequested(address indexed treasury, uint256 indexed cycle, address indexed recipient, uint256 amount, uint256 proposalId)',
  'event PayoutReleased(address indexed treasury, uint256 indexed cycle, uint256 proposalId)',
  'event CycleDistributed(address indexed treasury, uint256 indexed cycle, address indexed recipient, uint256 amount, uint256 paidMembers, uint256 members)',
  'event ContributionMissed(address indexed treasury, uint256 indexed cycle, address indexed member, uint256 totalMissed)',
  'event RotationCompleted(address indexed treasury, uint256 cycles)',
  'event RotationCancelled(address indexed treasury)',
];

export interface ModuleEvent {
  name: string;
  txHash: string;
  logIndex: number;
  blockNumber: number;
  args: Record<string, string | number>;
}
export interface RotationOnChain {
  active: boolean; completed: boolean; members: number; contribution: bigint; minimumBps: number;
  cycleSeconds: number; startedAt: number; currentCycle: number;
}
export interface RotationChain {
  chainId(): Promise<number>;
  head(): Promise<number>;
  events(module: string, treasury: string, fromBlock: number, toBlock: number): Promise<ModuleEvent[]>;
  rotation(module: string, treasury: string): Promise<RotationOnChain>;
  order(module: string, treasury: string): Promise<string[]>;
  cycleView(module: string, treasury: string, cycle: number): Promise<{ pool: bigint; paid: number; closed: boolean; distributed: boolean; payoutProposal: bigint }>;
  credit(module: string, treasury: string, member: string): Promise<bigint>;
  hasPaid(module: string, treasury: string, cycle: number, member: string): Promise<boolean>;
  missed(module: string, treasury: string, member: string): Promise<number>;
  moduleApproved(treasury: string, module: string): Promise<boolean>;
  treasuryMode(treasury: string): Promise<string>;
  depositFeeBps(treasury: string): Promise<number>;
  /** Decimals of the token this treasury holds (6 for USDC and USDT, 18 for the Mento dollar). */
  decimals(treasury: string): Promise<number>;
  encode(fn: string, args: unknown[]): string;
}

export function moduleAddress(): string {
  const a = process.env.CHAMA_ROTATION_MODULE_ADDRESS || process.env.ROTATION_MODULE_ADDRESS;
  if (!a || !ethers.isAddress(a)) throw new LiveRotationError(503, 'The rotation module is not configured.', 'MODULE_NOT_CONFIGURED');
  return ethers.getAddress(a);
}

export function createEthersRotationChain(): RotationChain {
  let provider: ethers.JsonRpcProvider | null = null;
  const p = () => {
    if (!provider) {
      const rpc = process.env.CELO_RPC_URL;
      if (!rpc) throw new LiveRotationError(503, 'CELO_RPC_URL is not configured', 'CHAIN_UNAVAILABLE');
      provider = new ethers.JsonRpcProvider(rpc);
    }
    return provider;
  };
  const iface = new ethers.Interface(MODULE_ABI);
  const mod = (a: string) => new ethers.Contract(a, MODULE_ABI, p());
  const tre = (a: string) => new ethers.Contract(a, [
    'function mode() view returns (uint8)',
    'function approvedProposers(address) view returns (bool)',
    'function registry() view returns (address)',
    'function stablecoin() view returns (address)',
  ], p());
  return {
    async chainId() { return Number((await p().getNetwork()).chainId); },
    async head() { return Number(await p().getBlockNumber()); },
    async events(module, treasury, fromBlock, toBlock) {
      if (toBlock < fromBlock) return [];
      const logs = await p().getLogs({ address: module, fromBlock, toBlock });
      const out: ModuleEvent[] = [];
      for (const l of logs) {
        let parsed: ethers.LogDescription | null = null;
        try { parsed = iface.parseLog({ topics: [...l.topics], data: l.data }); } catch { continue; }
        if (!parsed || !parsed.args.treasury || ethers.getAddress(parsed.args.treasury) !== ethers.getAddress(treasury)) {
          // action events carry the treasury as an indexed argument too; others are not ours
          if (!parsed || !parsed.args.treasury) continue;
          if (ethers.getAddress(parsed.args.treasury) !== ethers.getAddress(treasury)) continue;
        }
        const args: Record<string, string | number> = {};
        parsed.fragment.inputs.forEach((inp, i) => { const v = parsed!.args[i]; args[inp.name] = typeof v === 'bigint' ? v.toString() : String(v); });
        out.push({ name: parsed.name, txHash: l.transactionHash, logIndex: l.index, blockNumber: l.blockNumber, args });
      }
      return out.sort((a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex);
    },
    async rotation(module, treasury) {
      const r = await mod(module).getFunction('rotations')(treasury);
      return { active: r[0], completed: r[1], members: Number(r[2]), contribution: BigInt(r[3]), minimumBps: Number(r[4]), cycleSeconds: Number(r[5]), startedAt: Number(r[6]), currentCycle: Number(r[7]) };
    },
    async order(module, treasury) { return (await mod(module).getFunction('getOrder')(treasury)).map((a: string) => ethers.getAddress(a)); },
    async cycleView(module, treasury, cycle) {
      const m = mod(module);
      const [pool, paid, closed, distributed, pp] = await Promise.all([
        m.getFunction('pool')(treasury, cycle), m.getFunction('paidCount')(treasury, cycle), m.getFunction('closed')(treasury, cycle),
        m.getFunction('distributed')(treasury, cycle), m.getFunction('payoutProposal')(treasury, cycle),
      ]);
      return { pool: BigInt(pool), paid: Number(paid), closed, distributed, payoutProposal: BigInt(pp) };
    },
    async credit(module, treasury, member) { return BigInt(await mod(module).getFunction('creditOf')(treasury, member)); },
    async hasPaid(module, treasury, cycle, member) { return mod(module).getFunction('hasPaid')(treasury, cycle, member); },
    async missed(module, treasury, member) { return Number(await mod(module).getFunction('missedCount')(treasury, member)); },
    async moduleApproved(treasury, module) { return tre(treasury).getFunction('approvedProposers')(module); },
    async treasuryMode(treasury) { return Number(await tre(treasury).getFunction('mode')()) === 1 ? 'live_vault' : 'ledger_only'; },
    async depositFeeBps(treasury) {
      try {
        const reg = await tre(treasury).getFunction('registry')();
        const r = new ethers.Contract(reg, ['function feeBps() view returns (uint256)'], p());
        return Number(await r.getFunction('feeBps')());
      } catch { return 0; }
    },
    async decimals(treasury) {
      const token = await tre(treasury).getFunction('stablecoin')();
      const raw = await new ethers.Contract(token, ['function decimals() view returns (uint8)'], p()).getFunction('decimals')();
      return verifiedDecimals(token, Number(raw));
    },
    encode(fn, args) { return iface.encodeFunctionData(fn, args); },
  };
}

// ---------------------------------------------------------------------------

async function deploymentFor(daoId: string) {
  const [dep] = await db.select().from(daoTreasuryDeployments).where(eq(daoTreasuryDeployments.daoId, daoId)).limit(1);
  if (!dep || dep.status !== 'deployed' || !dep.address || !dep.verifiedAt) {
    throw new LiveRotationError(409, 'This DAO has no verified on-chain treasury.', 'NO_TREASURY');
  }
  return { address: ethers.getAddress(dep.address), chainId: dep.chainId as number };
}

async function walletOwner(daoId: string, wallet: string): Promise<string | null> {
  const [u] = await db
    .select({ id: users.id })
    .from(users)
    .innerJoin(daoMemberships, and(eq(daoMemberships.userId, users.id), eq(daoMemberships.daoId, daoId), eq(daoMemberships.status, 'approved')))
    .where(and(sql`lower(${users.walletAddress}) = ${wallet.toLowerCase()}`, sql`${users.walletVerifiedAt} IS NOT NULL`))
    .limit(1);
  return u?.id ?? null;
}

// ---------------------------------------------------------------------------
// plan

export interface RotationPlan {
  treasury: string;
  module: string;
  order: Array<{ userId: string; name: string; address: string; skipped: boolean }>;
  decimals: number;
  contribution: string; // whole tokens, net of the deposit fee
  depositNeeded: string; // what a member must deposit so that the net credit covers one contribution
  minimumBps: number;
  cycleSeconds: number;
  problems: string[];
  setup: { order: string[]; contribution: string; minimumBps: number; cycleSeconds: number; startAt: number } | null;
}

export async function planRotation(
  daoId: string,
  opts: { contribution?: string; minimumBps?: number; startAt?: number },
  chain: RotationChain = createEthersRotationChain()
): Promise<RotationPlan> {
  const dep = await deploymentFor(daoId);
  const module = moduleAddress();
  const problems: string[] = [];
  const [dao] = await db.select().from(daos).where(eq(daos.id, daoId)).limit(1);
  if (!dao) throw new LiveRotationError(404, 'DAO not found', 'NOT_FOUND');
  const seconds = FREQUENCY_SECONDS[String(dao.rotationFrequency || '')];
  if (!seconds) problems.push('This DAO has no rotation frequency (weekly, monthly or quarterly).');
  if ((await chain.treasuryMode(dep.address)) !== 'live_vault') problems.push('The treasury is not live yet.');
  if (!(await chain.moduleApproved(dep.address, module))) problems.push('The signers have not approved the rotation module for this treasury yet.');

  // members in join order, each with a verified wallet
  const rows = await db
    .select({ userId: users.id, name: users.username, wallet: users.walletAddress, verifiedAt: users.walletVerifiedAt, joinedAt: daoMemberships.joinedAt })
    .from(daoMemberships)
    .innerJoin(users, eq(users.id, daoMemberships.userId))
    .where(and(eq(daoMemberships.daoId, daoId), eq(daoMemberships.status, 'approved')));
  rows.sort((a, b) => new Date(a.joinedAt || 0).getTime() - new Date(b.joinedAt || 0).getTime());
  const standing = await db.select().from(daoMemberStanding).where(eq(daoMemberStanding.daoId, daoId));
  const skip = new Set(standing.filter((s) => s.skipNextRotation).map((s) => s.userId));
  const unwalleted = rows.filter((r) => !r.wallet || !r.verifiedAt || !ethers.isAddress(r.wallet));
  if (unwalleted.length) problems.push(`${unwalleted.length} member(s) have no verified wallet.`);
  const ordered = applySkips(
    rows.filter((r) => r.wallet && r.verifiedAt && ethers.isAddress(r.wallet)).map((r) => ({ userId: r.userId, name: String(r.name || 'Member'), address: ethers.getAddress(r.wallet!) })),
    skip
  ).map((m) => ({ ...m, skipped: skip.has(m.userId) }));
  if (ordered.length < 2) problems.push('At least two members with verified wallets are needed.');
  if (ordered.length > 50) problems.push('A live rotation supports at most 50 members.');

  const decimals = await chain.decimals(dep.address);
  const amountPattern = new RegExp(`^\\d{1,18}(\\.\\d{1,${Math.max(decimals, 1)}})?$`);
  if (opts.contribution && !amountPattern.test(opts.contribution)) problems.push(`The contribution can have at most ${decimals} decimal places.`);
  const contribution = opts.contribution && amountPattern.test(opts.contribution) ? ethers.parseUnits(opts.contribution, decimals) : 0n;
  if (contribution <= 0n) problems.push('Set the contribution per member per cycle.');
  const minimumBps = opts.minimumBps ?? DEFAULT_MINIMUM_BPS;
  if (!Number.isInteger(minimumBps) || minimumBps < 5000 || minimumBps > 10000) problems.push('Minimum participation must be between 50% and 100%.');

  const fee = await chain.depositFeeBps(dep.address);
  const depositNeeded = contribution > 0n ? (contribution * 10000n + BigInt(10000 - fee) - 1n) / BigInt(10000 - fee) : 0n;
  const ok = problems.length === 0;
  return {
    treasury: dep.address, module, order: ordered,
    contribution: ethers.formatUnits(contribution, decimals), depositNeeded: ethers.formatUnits(depositNeeded, decimals), decimals,
    minimumBps, cycleSeconds: seconds ?? 0, problems,
    setup: ok ? { order: ordered.map((o) => o.address), contribution: contribution.toString(), minimumBps, cycleSeconds: seconds, startAt: opts.startAt ?? 0 } : null,
  };
}

// ---------------------------------------------------------------------------
// state

export async function rotationState(daoId: string, viewerUserId: string | null, chain: RotationChain = createEthersRotationChain()) {
  const dep = await deploymentFor(daoId);
  const module = moduleAddress();
  const r = await chain.rotation(module, dep.address);
  const decimals = await chain.decimals(dep.address);
  const base = { treasury: dep.address, module, rotation: null as null | Record<string, unknown> };
  if (r.members === 0) return base;
  const order = await chain.order(module, dep.address);
  const people = await Promise.all(order.map(async (w) => ({ address: w, userId: await walletOwner(daoId, w) })));
  const cycle = r.currentCycle;
  const cv = await chain.cycleView(module, dep.address, cycle);
  const [viewer] = viewerUserId ? await db.select({ w: users.walletAddress }).from(users).where(eq(users.id, viewerUserId)).limit(1) : [];
  const mine = viewer?.w && ethers.isAddress(viewer.w) ? ethers.getAddress(viewer.w) : null;
  const myPosition = mine ? order.findIndex((w) => w === mine) : -1;
  const mePaid = mine && myPosition >= 0 ? await chain.hasPaid(module, dep.address, cycle, mine) : null;
  const myCredit = mine && myPosition >= 0 ? await chain.credit(module, dep.address, mine) : null;
  const recipient = order[cycle - 1] ?? null;
  const cycleEnd = r.startedAt + r.cycleSeconds * cycle;
  return {
    ...base,
    rotation: {
      active: r.active, completed: r.completed, members: r.members, contribution: ethers.formatUnits(r.contribution, decimals),
      minimumBps: r.minimumBps, cycleSeconds: r.cycleSeconds, startedAt: r.startedAt, currentCycle: cycle,
      cycle: { recipient, recipientUserId: recipient ? await walletOwner(daoId, recipient) : null, pool: ethers.formatUnits(cv.pool, decimals), paid: cv.paid, closed: cv.closed, distributed: cv.distributed, payoutRequested: cv.payoutProposal > 0n, onchainProposalId: cv.payoutProposal > 0n ? (cv.payoutProposal - 1n).toString() : null, endsAt: cycleEnd },
      order: people,
      viewer: mine ? { position: myPosition >= 0 ? myPosition + 1 : null, paidThisCycle: mePaid, creditAvailable: myCredit !== null ? ethers.formatUnits(myCredit, decimals) : null } : null,
    },
  };
}

// ---------------------------------------------------------------------------
// prepare (unsigned module calls for the caller's own wallet)

export type ModuleAction = 'proposeSetup' | 'confirmAction' | 'proposeReplaceMember' | 'proposeCancel' | 'claimContribution' | 'requestPayout' | 'releasePayout' | 'syncPayout';

export async function prepareModuleCall(input: {
  daoId: string; userId: string; action: ModuleAction; params: Record<string, any>;
}, chain: RotationChain = createEthersRotationChain()) {
  const dep = await deploymentFor(input.daoId);
  const module = moduleAddress();
  const [u] = await db.select({ w: users.walletAddress, v: users.walletVerifiedAt }).from(users).where(eq(users.id, input.userId)).limit(1);
  if (!u?.w || !u.v || !ethers.isAddress(u.w)) throw new LiveRotationError(409, 'You have no verified wallet.', 'NO_WALLET');
  const from = ethers.getAddress(u.w);
  const t = dep.address;
  const p = input.params || {};
  let fn: string; let args: unknown[];
  switch (input.action) {
    case 'proposeSetup': {
      const plan = await planRotation(input.daoId, { contribution: p.contribution, minimumBps: p.minimumBps, startAt: p.startAt }, chain);
      if (!plan.setup) throw new LiveRotationError(409, plan.problems.join(' '), 'NOT_READY');
      fn = 'proposeSetup';
      args = [t, [plan.setup.order, plan.setup.contribution, plan.setup.minimumBps, plan.setup.cycleSeconds, plan.setup.startAt]];
      break;
    }
    case 'confirmAction': fn = 'confirmAction'; args = [BigInt(p.actionId)]; break;
    case 'proposeReplaceMember': {
      if (!ethers.isAddress(p.oldWallet) || !ethers.isAddress(p.newWallet)) throw new LiveRotationError(400, 'oldWallet and newWallet are required.', 'BAD_REQUEST');
      if (!(await walletOwner(input.daoId, p.newWallet))) throw new LiveRotationError(409, 'The new wallet is not a verified wallet of a member of this DAO.', 'WALLET_NOT_VERIFIED');
      fn = 'proposeReplaceMember'; args = [t, p.oldWallet, p.newWallet]; break;
    }
    case 'proposeCancel': fn = 'proposeCancel'; args = [t]; break;
    case 'claimContribution': fn = 'claimContribution'; args = [t, from]; break; // for the caller only: claiming for others is a keeper's job
    case 'requestPayout': fn = 'requestPayout'; args = [t]; break;
    case 'releasePayout': fn = 'releasePayout'; args = [t, BigInt(p.cycle)]; break;
    case 'syncPayout': fn = 'syncPayout'; args = [t, BigInt(p.cycle)]; break;
    default: throw new LiveRotationError(400, 'Unknown action', 'BAD_REQUEST');
  }
  return { chainId: dep.chainId, from, to: module, data: chain.encode(fn, args), value: '0' };
}

// ---------------------------------------------------------------------------
// sync

export async function syncLiveRotation(daoId: string, chain: RotationChain = createEthersRotationChain()) {
  const dep = await deploymentFor(daoId);
  const module = moduleAddress();
  const chainId = await chain.chainId();
  if (chainId !== dep.chainId) throw new LiveRotationError(409, 'The configured chain is not this treasury\'s chain.', 'WRONG_CHAIN');

  const [cursor] = await db.select().from(rotationLiveCursors).where(eq(rotationLiveCursors.treasuryAddress, dep.address.toLowerCase())).limit(1);
  const head = await chain.head();
  const safe = head - ROTATION_CONFIRMATIONS;
  const from = cursor ? cursor.lastBlock + 1 : 0;
  const events = await chain.events(module, dep.address, from, safe);
  const decimals = await chain.decimals(dep.address);

  let applied = 0;
  for (const ev of events) {
    const wallet = (ev.args.member ?? ev.args.recipient ?? ev.args.newWallet) as string | undefined;
    const userId = wallet && ethers.isAddress(wallet) ? await walletOwner(daoId, wallet) : null;
    const amountRaw = ev.args.amount as string | undefined;
    const cycle = ev.args.cycle !== undefined ? Number(ev.args.cycle) : null;
    const inserted = await db.insert(rotationLiveEvents).values({
      daoId, treasuryAddress: dep.address.toLowerCase(), chainId, eventName: ev.name, cycle, memberWallet: wallet ? ethers.getAddress(wallet) : null, userId,
      amount: amountRaw ? ethers.formatUnits(amountRaw, decimals) : null, txHash: ev.txHash.toLowerCase(), logIndex: ev.logIndex, blockNumber: ev.blockNumber, data: ev.args as any,
    }).onConflictDoNothing().returning({ id: rotationLiveEvents.id });
    if (!inserted.length) continue; // already applied
    applied++;

    if (ev.name === 'RotationStarted') {
      await db.update(daos).set({ currentRotationCycle: 0, totalRotationCycles: Number(ev.args.members), updatedAt: new Date() } as any).where(eq(daos.id, daoId));
      // a member moved to the end for missing contributions has used that consequence
      const order = await chain.order(module, dep.address);
      const owners = (await Promise.all(order.map((w) => walletOwner(daoId, w)))).filter(Boolean) as string[];
      const skipped = (await db.select({ u: daoMemberStanding.userId }).from(daoMemberStanding).where(and(eq(daoMemberStanding.daoId, daoId), eq(daoMemberStanding.skipNextRotation, true)))).map((r) => r.u);
      await consumeSkips(daoId, skipped.filter((u) => owners.includes(u)));
    } else if (ev.name === 'CycleDistributed' && cycle) {
      await db.update(daos).set({ currentRotationCycle: cycle, updatedAt: new Date() } as any).where(eq(daos.id, daoId));
    } else if (ev.name === 'ContributionMissed' && cycle && userId) {
      await recordMiss({ daoId, userId, treasury: dep.address, cycle, txHash: ev.txHash });
    }
  }
  await db.insert(rotationLiveCursors).values({ treasuryAddress: dep.address.toLowerCase(), chainId, lastBlock: Math.max(safe, cursor?.lastBlock ?? 0) })
    .onConflictDoUpdate({ target: rotationLiveCursors.treasuryAddress, set: { lastBlock: Math.max(safe, cursor?.lastBlock ?? 0), updatedAt: new Date() } });
  return { head, safe, read: events.length, applied };
}

export async function listLiveRotationEvents(daoId: string, limit = 100) {
  return db.select().from(rotationLiveEvents).where(eq(rotationLiveEvents.daoId, daoId)).orderBy(desc(rotationLiveEvents.blockNumber), desc(rotationLiveEvents.logIndex)).limit(Math.min(limit, 500));
}
