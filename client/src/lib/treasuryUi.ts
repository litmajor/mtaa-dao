/**
 * Plain-language wording and small decisions for the treasury screens (going live, signers, payout
 * confirmation). Everything here is pure so it can be tested without a browser. The server decides what
 * is allowed; this file only explains it and picks which button to show.
 */

// ---------------------------------------------------------------------------
// Going live

export const READINESS_HINTS: Record<string, string> = {
  NO_TREASURY: 'Add at least 3 elders with verified wallets so a treasury contract can be created.',
  WRONG_CHAIN: 'The treasury is on a different network than the platform is connected to. Contact support.',
  ALREADY_LIVE: 'Nothing to do. This treasury already runs on chain.',
  TOO_FEW_SIGNERS: 'Add signers until there are at least 3 (see the Signers tab).',
  SIGNER_NOT_MEMBER: 'A signer is no longer an approved member. Replace them in the Signers tab first.',
  OPEN_LEDGER_PAYOUTS: 'Finish or cancel the payouts still open in the Withdrawal Settlements tab.',
  UNRECONCILED_PAYOUTS: 'Some payouts need a decision in the Withdrawal Settlements tab before going live.',
  ROTATION_PAYOUT_IN_FLIGHT: 'Wait for the rotation payout in progress to finish.',
  ROTATION_IN_PROGRESS: 'Let the current ledger rotation finish, then go live. The live rotation starts fresh.',
  MEMBER_NO_WALLET: 'Every member needs a verified wallet to contribute and be paid. Ask them to add and verify one.',
};

export interface ActivationLike {
  id: string;
  status: 'requested' | 'proposed' | 'activated' | 'cancelled' | 'failed';
  onchainProposalId?: string | null;
  activatedOutsidePlatform?: boolean;
  failureReason?: string | null;
  governanceProposalId?: string;
}

export type ChainStep = 'propose' | 'confirm' | 'execute' | 'done' | 'closed';

export interface StepView {
  key: string;
  label: string;
  state: 'done' | 'current' | 'todo';
}

/** The four steps of a change that goes through the signers: vote, propose, confirm and wait, done. */
export function chainSteps(status: string, hasChainProposal: boolean, done: boolean): StepView[] {
  const closed = ['cancelled', 'failed', 'stale', 'expired'].includes(status);
  const order = [
    { key: 'vote', label: 'DAO vote passed' },
    { key: 'propose', label: 'A signer proposes it on chain' },
    { key: 'approve', label: 'Signers confirm, then the delay passes' },
    { key: 'done', label: done ? 'Done on chain' : 'Done on chain' },
  ];
  let current = 1;
  if (hasChainProposal) current = 2;
  if (done) current = 4;
  return order.map((s, i) => ({
    key: s.key,
    label: s.label,
    state: closed ? (i < current ? 'done' : 'todo') : i < current ? 'done' : i === current ? 'current' : 'todo',
  }));
}

export function activationStatusLabel(a: ActivationLike | null | undefined): { label: string; tone: 'neutral' | 'good' | 'warn' | 'bad' } {
  if (!a) return { label: 'Ledger mode', tone: 'neutral' };
  switch (a.status) {
    case 'activated':
      return { label: a.activatedOutsidePlatform ? 'Live (switched by the signers)' : 'Live on chain', tone: 'good' };
    case 'requested':
      return { label: 'Approved by the DAO, waiting for a signer to propose', tone: 'warn' };
    case 'proposed':
      return { label: 'Proposed on chain, waiting for signers', tone: 'warn' };
    case 'cancelled':
      return { label: 'Cancelled', tone: 'neutral' };
    case 'failed':
      return { label: 'Did not go through', tone: 'bad' };
  }
}

/** Which on-chain button this person should see next for an open change. */
export function nextChainAction(opts: { status: string; hasChainProposal: boolean; isSigner: boolean }): ChainStep {
  if (['activated', 'executed'].includes(opts.status)) return 'done';
  if (!['requested', 'proposed'].includes(opts.status)) return 'closed';
  if (!opts.hasChainProposal) return opts.isSigner ? 'propose' : 'closed';
  return opts.isSigner ? 'confirm' : 'closed';
}

// ---------------------------------------------------------------------------
// Signers

export const HEALTH_COPY: Record<string, { title: string; tone: 'good' | 'warn' | 'bad'; detail: string }> = {
  ok: { title: 'Signers look healthy', tone: 'good', detail: 'Every signer looks reachable.' },
  attention: { title: 'Some signers need attention', tone: 'warn', detail: 'The quorum is still safe, but fix these soon.' },
  fragile: { title: 'Quorum is fragile', tone: 'warn', detail: 'If the quiet signers cannot sign, withdrawals will stall. Replace them now.' },
  stuck_risk: { title: 'Quorum cannot be reached', tone: 'bad', detail: 'Too few signers are reachable. Nobody, including the platform, can move funds until wallets are recovered.' },
};

export const FINDING_LABEL: Record<string, string> = {
  NO_VERIFIED_OWNER: 'Wallet belongs to no verified member',
  WALLET_RETIRED: 'Owner retired this wallet',
  LEFT_DAO: 'No longer a member',
  BANNED: 'Not allowed on the platform',
  NOT_ELDER: 'No longer an elder or officer',
  INACTIVE: 'Quiet for a long time',
};

export function findingReason(code: string): 'lost_wallet' | 'left_dao' | 'inactive' | 'governance' {
  if (code === 'WALLET_RETIRED' || code === 'NO_VERIFIED_OWNER') return 'lost_wallet';
  if (code === 'LEFT_DAO' || code === 'BANNED') return 'left_dao';
  if (code === 'INACTIVE' || code === 'NOT_ELDER') return 'inactive';
  return 'governance';
}

export type SignerChangeKind = 'swap' | 'add' | 'remove' | 'threshold';

export const KIND_LABEL: Record<SignerChangeKind, string> = {
  swap: 'Replace a signer',
  add: 'Add a signer',
  remove: 'Remove a signer',
  threshold: 'Change how many must approve',
};

/** Thresholds the contract accepts: at least 2, and always below the signer count. */
export function allowedThresholds(signerCount: number): number[] {
  const out: number[] = [];
  for (let t = 2; t <= signerCount - 1; t++) out.push(t);
  return out;
}

/** Why a request is not possible, in words, or null when it is. Mirrors the contract's own limits. */
export function requestProblem(opts: {
  kind: SignerChangeKind;
  signerCount: number;
  threshold: number;
  newThreshold?: number;
  hasOld?: boolean;
  hasNew?: boolean;
}): string | null {
  const { kind, signerCount: n, threshold: t } = opts;
  if (kind === 'swap' && (!opts.hasOld || !opts.hasNew)) return 'Choose the signer to replace and who takes the seat.';
  if (kind === 'add') {
    if (!opts.hasNew) return 'Choose who joins as a signer.';
    if (n >= 10) return 'A treasury can have at most 10 signers.';
  }
  if (kind === 'remove') {
    if (!opts.hasOld) return 'Choose the signer to remove.';
    if (n - 1 < 3) return 'A treasury needs at least 3 signers. Add one first, or replace instead of removing.';
    if (t > n - 2) return 'Removing would leave the approval count too close to the signer count. Add a signer first.';
  }
  if (kind === 'threshold') {
    if (opts.newThreshold === undefined || Number.isNaN(opts.newThreshold)) return 'Choose the new number of approvals.';
    if (opts.newThreshold === t) return 'That is already the current number.';
    if (!allowedThresholds(n).includes(opts.newThreshold)) {
      return n < 3 ? 'Not enough signers.' : `Approvals must be between 2 and ${n - 1}. Add a signer to allow more.`;
    }
  }
  return null;
}

export interface SignerChangePayload {
  kind: SignerChangeKind;
  oldAddress?: string;
  newUserId?: string;
  newThreshold?: number;
}

/** What the DAO vote must carry so it names exactly this change. */
export function buildSignerChangePayload(p: SignerChangePayload): SignerChangePayload {
  const out: SignerChangePayload = { kind: p.kind };
  if (p.kind === 'swap' || p.kind === 'remove') out.oldAddress = p.oldAddress;
  if (p.kind === 'swap' || p.kind === 'add') out.newUserId = p.newUserId;
  if (p.kind === 'threshold') out.newThreshold = Number(p.newThreshold);
  return out;
}

export interface VoteLike {
  id: string;
  title?: string;
  status?: string;
  proposalType?: string;
  executionData?: any;
  metadata?: any;
}

const same = (a?: string | null, b?: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

/** Same test the server applies: the vote must name exactly this change and nothing more. */
export function voteNamesChange(vote: VoteLike, want: SignerChangePayload): boolean {
  const named = vote.executionData?.signerChange ?? vote.metadata?.signerChange;
  if (!named || named.kind !== want.kind) return false;
  if (want.oldAddress ? !same(named.oldAddress, want.oldAddress) : !!named.oldAddress) return false;
  if (want.newUserId ? String(named.newUserId) !== want.newUserId : !!named.newUserId) return false;
  if (want.newThreshold !== undefined ? Number(named.newThreshold) !== want.newThreshold : named.newThreshold != null) return false;
  return true;
}

/** Passed votes of a type that no open or finished change has used yet. */
export function unusedPassedVotes(votes: VoteLike[], type: string, usedVoteIds: Iterable<string>): VoteLike[] {
  const used = new Set(usedVoteIds);
  return votes.filter((v) => v.proposalType === type && ['passed', 'executed'].includes(String(v.status)) && !used.has(v.id));
}

export function describeChange(c: {
  kind: SignerChangeKind;
  oldAddress?: string | null;
  newAddress?: string | null;
  newThreshold?: number | null;
  signerName?: string | null;
}): string {
  const short = (a?: string | null) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '—');
  switch (c.kind) {
    case 'swap': return `Replace ${short(c.oldAddress)} with ${c.signerName ? `${c.signerName} (${short(c.newAddress)})` : short(c.newAddress)}`;
    case 'add': return `Add ${c.signerName ? `${c.signerName} (${short(c.newAddress)})` : short(c.newAddress)}`;
    case 'remove': return `Remove ${short(c.oldAddress)}`;
    case 'threshold': return `Require ${c.newThreshold} approvals`;
  }
}

export const CHANGE_STATUS_LABEL: Record<string, { label: string; tone: 'neutral' | 'good' | 'warn' | 'bad' }> = {
  requested: { label: 'Approved, waiting for a signer to propose', tone: 'warn' },
  proposed: { label: 'Proposed on chain', tone: 'warn' },
  executed: { label: 'Done', tone: 'good' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
  expired: { label: 'Expired, ask again', tone: 'bad' },
  stale: { label: 'Out of date, the signers changed meanwhile', tone: 'bad' },
  reconciliation_required: { label: 'Chain differs from the request. Needs a look.', tone: 'bad' },
};

// ---------------------------------------------------------------------------
// Payout confirmation

export interface DisbursementLike {
  source: 'proposal' | 'rotation_cycle';
  mode: 'ledger' | 'onchain';
  confirmation: 'confirmed' | 'pending' | 'disputed' | 'not_required';
  attention: 'disputed' | 'unconfirmed_too_long' | null;
  viewer: { canConfirm: boolean; as: 'recipient' | 'second_officer' | null };
}

export function confirmationLabel(d: DisbursementLike): { label: string; tone: 'neutral' | 'good' | 'warn' | 'bad' } {
  if (d.confirmation === 'confirmed') return { label: 'Receipt confirmed', tone: 'good' };
  if (d.confirmation === 'disputed') return { label: 'Disputed, officers need to review', tone: 'bad' };
  if (d.confirmation === 'pending') {
    return d.attention === 'unconfirmed_too_long'
      ? { label: 'Not confirmed for over a week', tone: 'warn' }
      : { label: 'Waiting for confirmation', tone: 'warn' };
  }
  return { label: d.mode === 'onchain' ? 'Confirmed by the chain' : 'Not applicable', tone: 'neutral' };
}

export function confirmPrompt(as: 'recipient' | 'second_officer' | null): string {
  return as === 'second_officer'
    ? 'The payee is outside the DAO. Confirm only if you have seen proof that they were paid.'
    : 'Confirm only if the money has reached you.';
}

export function needsMyAction(items: DisbursementLike[]): number {
  return items.filter((d) => d.viewer?.canConfirm).length;
}
