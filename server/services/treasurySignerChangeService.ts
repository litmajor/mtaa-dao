/**
 * Replacing, adding and removing treasury signers, and noticing when a signer can no longer sign.
 *
 * The contract owns the rules: every signer change is an admin proposal that needs the signer quorum
 * and the long timelock, the signer count stays between 3 and 10, and the threshold stays below the
 * signer count so one lost wallet cannot freeze the treasury. This service does what surrounds it:
 *   - health: which signers have left, retired their wallet or gone quiet, and whether the quorum
 *     could still be reached without them
 *   - the DAO's own vote, which must name exactly this change and can be used once (an app-level gate)
 *   - the unsigned proposal for a signer's own wallet (the platform never signs)
 *   - following the chain, and keeping the stored signer roster equal to what the chain says
 *   - noticing changes the signers made without the platform
 *
 * Whatever happens, the chain's signer set wins. The database only records what the chain reported.
 */
import { listStanding } from './memberStandingService';
import { ethers } from 'ethers';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db';
import {
  daoMemberships,
  daoTreasuryDeployments,
  proposals,
  treasuryActivations,
  treasuryOnchainActions,
  treasurySignerChanges,
  treasuryWithdrawals,
  users,
  wallets,
} from '../../shared/schema';
import { createEthersActivationChain, type ActivationChain } from './treasuryActivationService';
import { createEthersSignerChain, prepareSignerTx, type SignerChain } from './treasurySignerService';

export class SignerChangeError extends Error {
  constructor(public status: number, message: string, public code: string) {
    super(message);
    this.name = 'SignerChangeError';
  }
}

export type SignerChangeRow = typeof treasurySignerChanges.$inferSelect;
export type SignerChangeKind = SignerChangeRow['kind'];

export const GOVERNANCE_PROPOSAL_TYPE = 'signer_change';
/** AdminAction values in ChamaTreasury.sol */
export const ADMIN_ACTION = { add: 0, remove: 1, swap: 2, threshold: 3 } as const;
export const MIN_SIGNERS = 3;
export const MAX_SIGNERS = 10;
export const MIN_THRESHOLD = 2;
const OPEN = ['requested', 'proposed'] as const;
const inactiveDays = () => Number(process.env.SIGNER_INACTIVE_DAYS || 90);
const confirmationDepth = () => Number(process.env.TREASURY_CONFIRMATIONS || 3);
const isUnique = (err: any) => err?.code === '23505' || err?.cause?.code === '23505';
const same = (a?: string | null, b?: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
export const changeText = (id: string) => `mtaadao:signer-change:${id}`;

// ---------------------------------------------------------------------------
// The contract's own rules, mirrored so a bad request fails here with a reason

export interface Roster {
  signers: string[];
  threshold: number;
}

export function rosterProblem(r: Roster): string | null {
  if (r.signers.length < MIN_SIGNERS) return `A treasury needs at least ${MIN_SIGNERS} signers.`;
  if (r.signers.length > MAX_SIGNERS) return `A treasury can have at most ${MAX_SIGNERS} signers.`;
  if (r.threshold < MIN_THRESHOLD) return `The threshold must be at least ${MIN_THRESHOLD}.`;
  if (r.threshold > r.signers.length - 1) {
    return 'The threshold must stay below the signer count, or one lost wallet would freeze the treasury. Add a signer first.';
  }
  return null;
}

export interface ChangeSpec {
  kind: SignerChangeKind;
  oldAddress?: string;
  newAddress?: string;
  newThreshold?: number;
}

/** The roster after a change, or the reason it is not allowed. */
export function applyChange(before: Roster, c: ChangeSpec): { after: Roster } | { problem: string } {
  const has = (a?: string) => before.signers.some((s) => same(s, a));
  let signers = [...before.signers];
  let threshold = before.threshold;
  switch (c.kind) {
    case 'swap':
      if (!has(c.oldAddress)) return { problem: 'The signer being replaced is not a signer on this treasury.' };
      if (!c.newAddress || has(c.newAddress)) return { problem: 'The new wallet is missing or already a signer.' };
      signers = signers.map((s) => (same(s, c.oldAddress) ? ethers.getAddress(c.newAddress!) : s));
      break;
    case 'add':
      if (!c.newAddress || has(c.newAddress)) return { problem: 'The new wallet is missing or already a signer.' };
      signers.push(ethers.getAddress(c.newAddress));
      break;
    case 'remove':
      if (!has(c.oldAddress)) return { problem: 'That wallet is not a signer on this treasury.' };
      signers = signers.filter((s) => !same(s, c.oldAddress));
      break;
    case 'threshold':
      if (!Number.isInteger(c.newThreshold)) return { problem: 'A new threshold is required.' };
      if (c.newThreshold === before.threshold) return { problem: 'That is already the threshold.' };
      threshold = c.newThreshold!;
      break;
  }
  const problem = rosterProblem({ signers, threshold });
  return problem ? { problem } : { after: { signers, threshold } };
}

// ---------------------------------------------------------------------------
// People and wallets

async function officerOf(daoId: string, userId: string) {
  const [m] = await db
    .select({ role: daoMemberships.role, isAdmin: daoMemberships.isAdmin, isElder: daoMemberships.isElder })
    .from(daoMemberships)
    .where(and(eq(daoMemberships.daoId, daoId), eq(daoMemberships.userId, userId), eq(daoMemberships.status, 'approved')))
    .limit(1);
  return !!m && !!(m.isAdmin || m.isElder || ['admin', 'elder', 'treasurer', 'owner'].includes(String(m.role)));
}

/** A new signer must be an approved elder or officer with a wallet they have proved they control. */
async function eligibleSigner(daoId: string, userId: string): Promise<{ address: string; name: string }> {
  const [u] = await db
    .select({ id: users.id, wallet: users.walletAddress, verifiedAt: users.walletVerifiedAt, username: users.username, banned: users.isBanned })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!u) throw new SignerChangeError(404, 'The new signer was not found.', 'SIGNER_NOT_FOUND');
  if (u.banned) throw new SignerChangeError(409, 'The new signer is not allowed to use the platform.', 'SIGNER_BANNED');
  if (!(await officerOf(daoId, userId))) {
    throw new SignerChangeError(409, 'The new signer must be an elder or officer of this DAO.', 'SIGNER_NOT_ELDER');
  }
  if (!u.wallet || !u.verifiedAt || !ethers.isAddress(u.wallet)) {
    throw new SignerChangeError(409, 'The new signer has no verified wallet yet.', 'WALLET_NOT_VERIFIED');
  }
  return { address: ethers.getAddress(u.wallet), name: String(u.username || 'Signer').slice(0, 32) };
}

async function deploymentOf(daoId: string) {
  const [dep] = await db.select().from(daoTreasuryDeployments).where(eq(daoTreasuryDeployments.daoId, daoId)).limit(1);
  if (!dep || dep.status !== 'deployed' || !dep.address || !dep.verifiedAt) {
    throw new SignerChangeError(409, 'This DAO has no verified on-chain treasury.', 'NO_TREASURY');
  }
  return dep;
}

async function readRoster(dep: { address: string | null; chainId: number }, chain: ActivationChain): Promise<Roster> {
  const actual = await chain.chainId();
  if (actual !== dep.chainId) throw new SignerChangeError(503, `Connected to chain ${actual}, treasury is on ${dep.chainId}.`, 'WRONG_CHAIN');
  const [signers, threshold] = await Promise.all([chain.signers(dep.address!), chain.threshold(dep.address!)]);
  return { signers: signers.map((s) => ethers.getAddress(s)), threshold };
}

// ---------------------------------------------------------------------------
// Health

export type FindingCode = 'NO_VERIFIED_OWNER' | 'WALLET_RETIRED' | 'LEFT_DAO' | 'BANNED' | 'NOT_ELDER' | 'INACTIVE';
export interface Finding {
  signer: string;
  userId: string | null;
  code: FindingCode;
  severity: 'critical' | 'warning';
  message: string;
}
export interface SignerHealth {
  status: 'ok' | 'attention' | 'fragile' | 'stuck_risk';
  signers: number;
  threshold: number;
  /** How many signers can be lost before the quorum cannot be reached. */
  tolerance: number;
  findings: Finding[];
  summary: string;
  replacements: Array<{ userId: string; address: string; name: string }>;
  canRemoveOne: boolean;
  /** Everyone who can sign now, with the member each wallet belongs to when known. */
  roster: Array<{ address: string; userId: string | null; name: string | null }>;
}

export async function signerHealth(daoId: string, chain: ActivationChain = createEthersActivationChain(), now = new Date()): Promise<SignerHealth> {
  const dep = await deploymentOf(daoId);
  const roster = await readRoster(dep, chain);
  const cutoff = new Date(now.getTime() - inactiveDays() * 86_400_000);
  const findings: Finding[] = [];
  const people: SignerHealth['roster'] = [];

  for (const addr of roster.signers) {
    const [owner] = await db
      .select({ id: users.id, lastLoginAt: users.lastLoginAt, banned: users.isBanned, username: users.username })
      .from(users)
      .where(and(sql`lower(${users.walletAddress}) = ${addr.toLowerCase()}`, sql`${users.walletVerifiedAt} IS NOT NULL`))
      .limit(1);

    people.push({ address: addr, userId: owner?.id ?? null, name: owner?.username ? String(owner.username) : null });
    if (!owner) {
      // The address is no longer anyone's verified wallet. A wallet the user retired points to a lost key.
      const [w] = await db.select({ userId: wallets.userId, isActive: wallets.isActive }).from(wallets)
        .where(sql`lower(${wallets.address}) = ${addr.toLowerCase()}`).limit(1);
      if (w && !w.isActive) {
        findings.push({ signer: addr, userId: w.userId, code: 'WALLET_RETIRED', severity: 'critical', message: 'The owner retired this wallet. Replace it with their new one.' });
      } else {
        findings.push({ signer: addr, userId: w?.userId ?? null, code: 'NO_VERIFIED_OWNER', severity: 'critical', message: 'This wallet is no longer the verified wallet of any member.' });
      }
      continue;
    }
    if (owner.banned) {
      findings.push({ signer: addr, userId: owner.id, code: 'BANNED', severity: 'critical', message: 'The owner is no longer allowed on the platform.' });
      continue;
    }
    const [m] = await db
      .select({ role: daoMemberships.role, isAdmin: daoMemberships.isAdmin, isElder: daoMemberships.isElder })
      .from(daoMemberships)
      .where(and(eq(daoMemberships.daoId, daoId), eq(daoMemberships.userId, owner.id), eq(daoMemberships.status, 'approved')))
      .limit(1);
    if (!m) {
      findings.push({ signer: addr, userId: owner.id, code: 'LEFT_DAO', severity: 'critical', message: 'The owner is no longer a member of this DAO.' });
      continue;
    }
    if (!(m.isAdmin || m.isElder || ['admin', 'elder', 'treasurer', 'owner'].includes(String(m.role)))) {
      findings.push({ signer: addr, userId: owner.id, code: 'NOT_ELDER', severity: 'warning', message: 'The owner is no longer an elder or officer.' });
    }
    const [last] = await db
      .select({ at: sql<Date | null>`max(${treasuryOnchainActions.createdAt})` })
      .from(treasuryOnchainActions)
      .where(and(eq(treasuryOnchainActions.daoId, daoId), sql`lower(${treasuryOnchainActions.fromAddress}) = ${addr.toLowerCase()}`));
    const seen = [owner.lastLoginAt, last?.at ? new Date(last.at as any) : null].filter((d): d is Date => !!d);
    const latest = seen.length ? new Date(Math.max(...seen.map((d) => d.getTime()))) : null;
    if (!latest || latest < cutoff) {
      findings.push({
        signer: addr, userId: owner.id, code: 'INACTIVE', severity: 'warning',
        message: `No activity for ${inactiveDays()} days. This is not proof the wallet is lost.`,
      });
    }
  }

  const n = roster.signers.length;
  const critical = findings.filter((f) => f.severity === 'critical').length;
  const all = new Set(findings.map((f) => f.signer.toLowerCase())).size;
  let status: SignerHealth['status'] = 'ok';
  if (n - critical < roster.threshold) status = 'stuck_risk';
  else if (n - all < roster.threshold) status = 'fragile';
  else if (findings.length) status = 'attention';

  const summary = {
    ok: 'Every signer looks reachable.',
    attention: 'Some signers need attention, but the quorum is still safe.',
    fragile: `Losing the signers who are quiet would leave fewer than ${roster.threshold} able to sign. Replace them soon.`,
    stuck_risk: `Fewer than ${roster.threshold} signers are reachable. Withdrawals and signer changes cannot reach the quorum until wallets are recovered. The platform cannot override this by design.`,
  }[status];

  // Elders who could take a seat: verified wallet, not already a signer.
  const elders = await db
    .select({ id: users.id, wallet: users.walletAddress, username: users.username })
    .from(daoMemberships)
    .innerJoin(users, eq(users.id, daoMemberships.userId))
    .where(and(
      eq(daoMemberships.daoId, daoId),
      eq(daoMemberships.status, 'approved'),
      sql`(${daoMemberships.isElder} = true OR ${daoMemberships.isAdmin} = true OR ${daoMemberships.role} IN ('elder','admin','treasurer'))`,
      sql`${users.walletVerifiedAt} IS NOT NULL`,
      sql`${users.walletAddress} IS NOT NULL`
    ))
    .limit(50);
  // Members restricted after missed rotation contributions are not offered a seat.
  const restricted = new Set((await listStanding(daoId)).filter((r) => r.restricted).map((r) => r.userId));
  const replacements = elders
    .filter((e) => !restricted.has(e.id))
    .filter((e) => e.wallet && ethers.isAddress(e.wallet) && !roster.signers.some((s) => same(s, e.wallet)))
    .map((e) => ({ userId: e.id, address: ethers.getAddress(e.wallet!), name: String(e.username || 'Signer') }));

  return {
    status, signers: n, threshold: roster.threshold, tolerance: n - roster.threshold, findings, summary, replacements,
    canRemoveOne: !rosterProblem({ signers: roster.signers.slice(1), threshold: roster.threshold }),
    roster: people,
  };
}

// ---------------------------------------------------------------------------
// Requests

async function load(id: string): Promise<SignerChangeRow> {
  const [c] = await db.select().from(treasurySignerChanges).where(eq(treasurySignerChanges.id, id)).limit(1);
  if (!c) throw new SignerChangeError(404, 'Signer change not found', 'NOT_FOUND');
  return c;
}

async function move(id: string, from: SignerChangeRow['status'][], patch: Partial<typeof treasurySignerChanges.$inferInsert>) {
  const [row] = await db
    .update(treasurySignerChanges)
    .set({ ...patch, updatedAt: new Date() })
    .where(and(eq(treasurySignerChanges.id, id), inArray(treasurySignerChanges.status, from)))
    .returning();
  return row ?? null;
}

export interface RequestInput {
  daoId: string;
  userId: string;
  governanceProposalId: string;
  kind: SignerChangeKind;
  reason: 'lost_wallet' | 'inactive' | 'left_dao' | 'governance' | 'safety';
  oldAddress?: string;
  newUserId?: string;
  newThreshold?: number;
}

/** The vote must name exactly this change, so one vote cannot authorise a different one. */
function voteNamesChange(vote: { executionData: unknown; metadata: unknown }, want: { kind: string; oldAddress?: string; newUserId?: string; newThreshold?: number }): boolean {
  const named = (vote.executionData as any)?.signerChange ?? (vote.metadata as any)?.signerChange;
  if (!named || named.kind !== want.kind) return false;
  if (want.oldAddress && !same(named.oldAddress, want.oldAddress)) return false;
  if (want.newUserId && String(named.newUserId) !== want.newUserId) return false;
  if (want.newThreshold !== undefined && Number(named.newThreshold) !== want.newThreshold) return false;
  // nothing extra may be named that the request does not carry
  if (!want.oldAddress && named.oldAddress) return false;
  if (!want.newUserId && named.newUserId) return false;
  if (want.newThreshold === undefined && named.newThreshold !== undefined && named.newThreshold !== null) return false;
  return true;
}

export async function requestChange(input: RequestInput, chain: ActivationChain = createEthersActivationChain()): Promise<SignerChangeRow> {
  if (!(await officerOf(input.daoId, input.userId))) {
    throw new SignerChangeError(403, 'Only an elder, treasurer or admin can request a signer change.', 'NOT_AUTHORISED');
  }
  const dep = await deploymentOf(input.daoId);

  const [vote] = await db
    .select({ id: proposals.id, daoId: proposals.daoId, status: proposals.status, type: proposals.proposalType, executionData: proposals.executionData, metadata: proposals.metadata })
    .from(proposals)
    .where(eq(proposals.id, input.governanceProposalId))
    .limit(1);
  if (!vote || vote.daoId !== input.daoId) throw new SignerChangeError(404, 'Governance proposal not found for this DAO', 'VOTE_NOT_FOUND');
  if (vote.type !== GOVERNANCE_PROPOSAL_TYPE) {
    throw new SignerChangeError(400, `The proposal must be of type "${GOVERNANCE_PROPOSAL_TYPE}".`, 'WRONG_VOTE_TYPE');
  }
  if (!['passed', 'executed'].includes(String(vote.status))) {
    throw new SignerChangeError(409, 'The DAO has not approved this change yet.', 'VOTE_NOT_PASSED');
  }
  if (!voteNamesChange(vote, input)) {
    throw new SignerChangeError(409, 'The DAO vote does not name exactly this change.', 'VOTE_DOES_NOT_MATCH');
  }

  const roster = await readRoster(dep, chain);
  let newSigner: { address: string; name: string } | null = null;
  if (input.kind === 'swap' || input.kind === 'add') {
    if (!input.newUserId) throw new SignerChangeError(400, 'newUserId is required.', 'BAD_PARAMS');
    newSigner = await eligibleSigner(input.daoId, input.newUserId);
  }
  const old = input.oldAddress && ethers.isAddress(input.oldAddress) ? ethers.getAddress(input.oldAddress) : undefined;
  if ((input.kind === 'swap' || input.kind === 'remove') && !old) throw new SignerChangeError(400, 'oldAddress is required.', 'BAD_PARAMS');

  const result = applyChange(roster, { kind: input.kind, oldAddress: old, newAddress: newSigner?.address, newThreshold: input.newThreshold });
  if ('problem' in result) throw new SignerChangeError(409, result.problem, 'NOT_ALLOWED');

  // Every executed change voids what is pending on the chain. Say so up front.
  const [openWithdrawals] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(treasuryWithdrawals)
    .where(and(eq(treasuryWithdrawals.daoId, input.daoId), eq(treasuryWithdrawals.settlementMode, 'onchain'),
      inArray(treasuryWithdrawals.state, ['awaiting_chain', 'proposed'])));
  const [openActivation] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(treasuryActivations)
    .where(and(eq(treasuryActivations.daoId, input.daoId), inArray(treasuryActivations.status, ['requested', 'proposed'])));

  try {
    const [row] = await db
      .insert(treasurySignerChanges)
      .values({
        daoId: input.daoId, kind: input.kind, reason: input.reason, status: 'requested',
        requestedBy: input.userId, governanceProposalId: input.governanceProposalId,
        treasuryAddress: ethers.getAddress(dep.address!), chainId: dep.chainId,
        oldAddress: old ?? null, newAddress: newSigner?.address ?? null, newUserId: input.newUserId ?? null,
        signerName: newSigner?.name ?? null, newThreshold: input.kind === 'threshold' ? input.newThreshold! : null,
        signersBefore: roster.signers, thresholdBefore: roster.threshold,
        signersAfter: result.after.signers, thresholdAfter: result.after.threshold,
        impact: { pendingWithdrawalsToReopen: openWithdrawals?.n ?? 0, openActivation: (openActivation?.n ?? 0) > 0 },
      })
      .returning();
    return row;
  } catch (err) {
    if (isUnique(err)) {
      throw new SignerChangeError(409, 'A signer change is already open for this DAO, or that vote was already used.', 'ALREADY_OPEN');
    }
    throw err;
  }
}

export async function cancelChange(input: { changeId: string; daoId: string; userId: string }): Promise<SignerChangeRow> {
  const c = await load(input.changeId);
  if (c.daoId !== input.daoId) throw new SignerChangeError(404, 'Signer change not found', 'NOT_FOUND');
  if (!(await officerOf(c.daoId, input.userId))) throw new SignerChangeError(403, 'Only an officer can cancel.', 'NOT_AUTHORISED');
  const row = await move(c.id, ['requested'], { status: 'cancelled', failureReason: 'Cancelled before a chain proposal was made' });
  if (!row) throw new SignerChangeError(409, `Change is ${c.status}; once a chain proposal exists it is cancelled on chain.`, 'BAD_STATE');
  return row;
}

const argsFor = (c: SignerChangeRow) => {
  switch (c.kind) {
    case 'swap': return { action: ADMIN_ACTION.swap, target: c.oldAddress!, target2: c.newAddress!, text: c.signerName ?? 'Signer' };
    case 'add': return { action: ADMIN_ACTION.add, target: c.newAddress!, text: c.signerName ?? 'Signer' };
    case 'remove': return { action: ADMIN_ACTION.remove, target: c.oldAddress!, text: changeText(c.id) };
    case 'threshold': return { action: ADMIN_ACTION.threshold, a: c.newThreshold!, text: changeText(c.id) };
  }
};

/** The unsigned transaction a current signer sends from their own wallet. Re-checks the chain first. */
export async function prepareChange(
  input: { changeId: string; daoId: string; userId: string },
  chain: ActivationChain = createEthersActivationChain(),
  signerChain: SignerChain = createEthersSignerChain()
) {
  const c = await load(input.changeId);
  if (c.daoId !== input.daoId) throw new SignerChangeError(404, 'Signer change not found', 'NOT_FOUND');
  if (c.status !== 'requested') throw new SignerChangeError(409, `Change is ${c.status}`, 'BAD_STATE');
  const dep = await deploymentOf(c.daoId);
  const roster = await readRoster(dep, chain);
  if (!sameRoster(roster, { signers: c.signersBefore, threshold: c.thresholdBefore })) {
    await move(c.id, ['requested'], { status: 'stale', failureReason: 'The signer set changed since this was requested' });
    throw new SignerChangeError(409, 'The signer set changed since this was requested. Ask again.', 'STALE');
  }
  return prepareSignerTx({ daoId: c.daoId, userId: input.userId, action: 'proposeAdmin', params: argsFor(c) }, signerChain);
}

function sameRoster(a: Roster, b: Roster): boolean {
  if (a.threshold !== b.threshold || a.signers.length !== b.signers.length) return false;
  const set = new Set(a.signers.map((s) => s.toLowerCase()));
  return b.signers.every((s) => set.has(s.toLowerCase()));
}

// ---------------------------------------------------------------------------
// Following the chain

export async function syncChange(id: string, chain: ActivationChain = createEthersActivationChain()): Promise<SignerChangeRow> {
  let c = await load(id);
  if (!OPEN.includes(c.status as any)) return c;
  const dep = await deploymentOf(c.daoId);
  const now = await readRoster(dep, chain);
  const after: Roster = { signers: c.signersAfter ?? [], threshold: c.thresholdAfter ?? 0 };

  // The chain already shows the approved result: it happened, through our proposal or another.
  if (sameRoster(now, after)) return finishChange(c, chain, now);
  // Neither before nor after: something else changed the signers, and this proposal is void.
  if (!sameRoster(now, { signers: c.signersBefore, threshold: c.thresholdBefore })) {
    return (await move(c.id, [...OPEN], { status: 'stale', failureReason: 'The signer set changed after the vote' })) ?? c;
  }

  // Link the chain proposal a signer made for exactly this change.
  if (!c.onchainProposalId) {
    const a = argsFor(c) as Record<string, any>;
    const candidates = await db
      .select()
      .from(treasuryOnchainActions)
      .where(and(
        eq(treasuryOnchainActions.daoId, c.daoId),
        eq(treasuryOnchainActions.action, 'proposeAdmin'),
        inArray(treasuryOnchainActions.state, ['included', 'confirmed', 'reconciled']),
        sql`${treasuryOnchainActions.proposalId} IS NOT NULL`,
        sql`${treasuryOnchainActions.createdAt} >= (SELECT created_at FROM treasury_signer_changes WHERE id = ${c.id})`,
        sql`(${treasuryOnchainActions.args}->>'action') = ${String(a.action)}`,
        sql`lower(coalesce(${treasuryOnchainActions.args}->>'target', '')) = ${(a.target ?? ethers.ZeroAddress).toLowerCase()}`,
        sql`lower(coalesce(${treasuryOnchainActions.args}->>'target2', '')) = ${(a.target2 ?? ethers.ZeroAddress).toLowerCase()}`,
        sql`(${treasuryOnchainActions.args}->>'a') = ${String(a.a ?? 0)}`
      ));
    for (const cand of candidates) {
      const cp = await chain.readProposal(c.treasuryAddress, cand.proposalId!);
      if (!cp || cp.kind !== 1 || cp.status === 3 || cp.stale || cp.expired) continue;
      try {
        const linked = await move(c.id, ['requested'], {
          status: 'proposed', onchainProposalId: cand.proposalId, proposalTxHash: cand.txHash, proposalBlock: cand.blockNumber ?? null,
        });
        if (linked) { c = linked; break; }
      } catch (err) {
        if (!isUnique(err)) throw err;
      }
    }
  }

  if (c.onchainProposalId) {
    const cp = await chain.readProposal(c.treasuryAddress, c.onchainProposalId);
    if (!cp) return (await move(c.id, ['proposed'], { status: 'expired', failureReason: 'Chain proposal not found' })) ?? c;
    if (cp.status === 3) return (await move(c.id, ['proposed'], { status: 'cancelled', failureReason: 'Cancelled on chain' })) ?? c;
    if (cp.status !== 2 && cp.stale) return (await move(c.id, ['proposed'], { status: 'stale', failureReason: 'Signer set changed after the proposal' })) ?? c;
    if (cp.status !== 2 && cp.expired) return (await move(c.id, ['proposed'], { status: 'expired', failureReason: 'Proposal expired before execution' })) ?? c;
  }
  return c;
}

async function finishChange(c: SignerChangeRow, chain: ActivationChain, now: Roster): Promise<SignerChangeRow> {
  let txHash: string | null = null;
  let block: number | null = null;
  let outside = !c.onchainProposalId;
  if (c.onchainProposalId) {
    const ex = await chain.findExecution(c.treasuryAddress, c.onchainProposalId, Math.max(0, (c.proposalBlock ?? 0) - 1));
    if (ex) {
      txHash = ex.txHash.toLowerCase();
      block = ex.blockNumber;
      if ((await chain.blockNumber()) - ex.blockNumber + 1 < confirmationDepth()) return c; // seen, not deep enough yet
    } else {
      outside = true;
    }
  }
  const row = await move(c.id, [...OPEN], {
    status: 'executed', executionTxHash: txHash, executionBlock: block, executedOutsidePlatform: outside,
    signersAfter: now.signers, thresholdAfter: now.threshold, executedAt: new Date(), failureReason: null,
  });
  if (!row) return load(c.id);
  await adoptRoster(c.daoId, now, row.newAddress && row.signerName ? { [row.newAddress.toLowerCase()]: row.signerName } : {});
  return row;
}

/** Make the stored roster equal what the chain reports. The chain is never changed from here. */
async function adoptRoster(daoId: string, roster: Roster, names: Record<string, string> = {}): Promise<void> {
  await db.transaction(async (tx) => {
    const [dep] = await tx.select().from(daoTreasuryDeployments).where(eq(daoTreasuryDeployments.daoId, daoId)).for('update').limit(1);
    if (!dep) return;
    const known = new Map<string, string>(
      ((dep.expectedSigners as Array<{ address: string; name: string }> | null) ?? []).map((s) => [s.address.toLowerCase(), s.name])
    );
    await tx
      .update(daoTreasuryDeployments)
      .set({
        expectedSigners: roster.signers.map((address) => ({
          address, name: known.get(address.toLowerCase()) ?? names[address.toLowerCase()] ?? 'Signer',
        })),
        totalSigners: roster.signers.length,
        requiredSignatures: roster.threshold,
        updatedAt: new Date(),
      } as any)
      .where(eq(daoTreasuryDeployments.id, dep.id));
  });
}

/**
 * Signers can change the set without the platform. When the chain differs from the stored roster and no
 * request explains it, record the change as made outside the platform and adopt the chain's set.
 */
export async function detectSignerDrift(
  daoId: string,
  chain: ActivationChain = createEthersActivationChain()
): Promise<{ drift: boolean; adopted: boolean }> {
  const [dep] = await db.select().from(daoTreasuryDeployments).where(eq(daoTreasuryDeployments.daoId, daoId)).limit(1);
  if (!dep || dep.status !== 'deployed' || !dep.address) return { drift: false, adopted: false };
  const now = await readRoster(dep, chain);
  const stored: Roster = {
    signers: ((dep.expectedSigners as Array<{ address: string }> | null) ?? []).map((s) => ethers.getAddress(s.address)),
    threshold: dep.requiredSignatures ?? 0,
  };
  if (sameRoster(now, stored)) return { drift: false, adopted: false };
  if (stored.signers.length === 0) {
    // Nothing was ever stored (an older record): take the chain's set as the starting point.
    await adoptRoster(daoId, now);
    return { drift: false, adopted: true };
  }

  const open = await db.select().from(treasurySignerChanges)
    .where(and(eq(treasurySignerChanges.daoId, daoId), inArray(treasurySignerChanges.status, [...OPEN]))).limit(1);
  if (open.length) {
    await syncChange(open[0].id, chain); // it may explain the difference
    return { drift: true, adopted: false };
  }

  const added = now.signers.filter((s) => !stored.signers.some((o) => same(o, s)));
  const removed = stored.signers.filter((s) => !now.signers.some((o) => same(o, s)));
  const kind: SignerChangeKind =
    added.length === 0 && removed.length === 0 ? 'threshold'
    : removed.length === 0 ? 'add'
    : added.length === 0 ? 'remove'
    : 'swap';
  await db.insert(treasurySignerChanges).values({
    daoId, kind, reason: 'governance', status: 'executed', executedOutsidePlatform: true,
    treasuryAddress: ethers.getAddress(dep.address), chainId: dep.chainId,
    oldAddress: removed[0] ?? null, newAddress: added[0] ?? null,
    newThreshold: kind === 'threshold' ? now.threshold : null,
    signersBefore: stored.signers, thresholdBefore: stored.threshold,
    signersAfter: now.signers, thresholdAfter: now.threshold,
    impact: { note: 'Made by the signers without the platform', added, removed },
    executedAt: new Date(),
  });
  await adoptRoster(daoId, now);
  return { drift: true, adopted: true };
}

export async function refreshSignerChanges(opts: { chain?: ActivationChain; drift?: boolean } = {}): Promise<{ checked: number; errors: number }> {
  const chain = opts.chain ?? createEthersActivationChain();
  let errors = 0;
  const open = await db.select({ id: treasurySignerChanges.id }).from(treasurySignerChanges)
    .where(inArray(treasurySignerChanges.status, [...OPEN])).limit(100);
  for (const r of open) {
    try { await syncChange(r.id, chain); } catch { errors++; }
  }
  let checked = open.length;
  if (opts.drift) {
    const deployed = await db.select({ daoId: daoTreasuryDeployments.daoId }).from(daoTreasuryDeployments)
      .where(eq(daoTreasuryDeployments.status, 'deployed')).limit(200);
    for (const d of deployed) {
      checked++;
      try { await detectSignerDrift(d.daoId, chain); } catch { errors++; }
    }
  }
  return { checked, errors };
}

export async function listChanges(daoId: string): Promise<SignerChangeRow[]> {
  return db.select().from(treasurySignerChanges).where(eq(treasurySignerChanges.daoId, daoId)).orderBy(desc(treasurySignerChanges.createdAt)).limit(30);
}
