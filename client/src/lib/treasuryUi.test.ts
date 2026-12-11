import { describe, it, expect } from 'vitest';
import {
  allowedThresholds, requestProblem, voteNamesChange, unusedPassedVotes, buildSignerChangePayload,
  chainSteps, nextChainAction, confirmationLabel, needsMyAction, activationStatusLabel, describeChange,
} from './treasuryUi';

const A = '0x1111111111111111111111111111111111111111';

describe('thresholds', () => {
  it('never allows approvals equal to the signer count', () => {
    expect(allowedThresholds(3)).toEqual([2]);
    expect(allowedThresholds(5)).toEqual([2, 3, 4]);
    expect(allowedThresholds(2)).toEqual([]);
  });
  it('explains refusals the contract would make', () => {
    expect(requestProblem({ kind: 'remove', signerCount: 3, threshold: 2, hasOld: true })).toMatch(/at least 3/);
    expect(requestProblem({ kind: 'remove', signerCount: 4, threshold: 3, hasOld: true })).toMatch(/too close/);
    expect(requestProblem({ kind: 'remove', signerCount: 5, threshold: 3, hasOld: true })).toBeNull();
    expect(requestProblem({ kind: 'add', signerCount: 10, threshold: 3, hasNew: true })).toMatch(/at most 10/);
    expect(requestProblem({ kind: 'add', signerCount: 3, threshold: 2, hasNew: true })).toBeNull();
    expect(requestProblem({ kind: 'threshold', signerCount: 3, threshold: 2, newThreshold: 3 })).toMatch(/between 2 and 2/);
    expect(requestProblem({ kind: 'threshold', signerCount: 3, threshold: 2, newThreshold: 2 })).toMatch(/already/);
    expect(requestProblem({ kind: 'swap', signerCount: 3, threshold: 2, hasOld: true })).toMatch(/Choose/);
  });
});

describe('vote matching', () => {
  const want = buildSignerChangePayload({ kind: 'swap', oldAddress: A, newUserId: 'u1' });
  it('accepts a vote that names exactly this change, ignoring address case', () => {
    expect(voteNamesChange({ id: 'v', executionData: { signerChange: { kind: 'swap', oldAddress: A.toUpperCase().replace('0X', '0x'), newUserId: 'u1' } } }, want)).toBe(true);
  });
  it('rejects a vote naming a different or broader change', () => {
    expect(voteNamesChange({ id: 'v', executionData: { signerChange: { kind: 'swap', oldAddress: A, newUserId: 'u2' } } }, want)).toBe(false);
    expect(voteNamesChange({ id: 'v', executionData: { signerChange: { kind: 'swap', oldAddress: A, newUserId: 'u1', newThreshold: 2 } } }, want)).toBe(false);
    expect(voteNamesChange({ id: 'v', executionData: {} }, want)).toBe(false);
  });
  it('payload carries only the fields its kind needs', () => {
    expect(buildSignerChangePayload({ kind: 'remove', oldAddress: A, newUserId: 'x', newThreshold: 9 })).toEqual({ kind: 'remove', oldAddress: A });
    expect(buildSignerChangePayload({ kind: 'threshold', newThreshold: 3 })).toEqual({ kind: 'threshold', newThreshold: 3 });
  });
  it('lists only passed votes that are not already used', () => {
    const votes = [
      { id: '1', proposalType: 'signer_change', status: 'passed' },
      { id: '2', proposalType: 'signer_change', status: 'active' },
      { id: '3', proposalType: 'signer_change', status: 'passed' },
      { id: '4', proposalType: 'treasury_activation', status: 'passed' },
    ];
    expect(unusedPassedVotes(votes, 'signer_change', ['3']).map((v) => v.id)).toEqual(['1']);
  });
});

describe('activation steps', () => {
  it('marks the current step', () => {
    const s = chainSteps('requested', false, false);
    expect(s.filter((x) => x.state === 'current')).toHaveLength(1);
    expect(chainSteps('proposed', true, false).some((x) => x.state === 'done')).toBe(true);
  });
  it('only a signer is told to act on chain', () => {
    expect(nextChainAction({ status: 'requested', hasChainProposal: false, isSigner: true })).toBe('propose');
    expect(nextChainAction({ status: 'activated', hasChainProposal: true, isSigner: true })).toBe('done');
    expect(activationStatusLabel(null).label).toBeTruthy();
  });
});

describe('payout confirmation', () => {
  const base = { source: 'proposal', mode: 'ledger', confirmation: 'pending', attention: null, viewer: { canConfirm: false, as: null } } as const;
  it('labels states', () => {
    expect(confirmationLabel({ ...base }).tone).toBe('warn');
    expect(confirmationLabel({ ...base, confirmation: 'confirmed' }).tone).toBe('good');
    expect(confirmationLabel({ ...base, confirmation: 'disputed', attention: 'disputed' }).tone).toBe('bad');
    expect(confirmationLabel({ ...base, attention: 'unconfirmed_too_long' }).label).toMatch(/week/);
  });
  it('counts only payouts the viewer may close', () => {
    expect(needsMyAction([base, { ...base, viewer: { canConfirm: true, as: 'recipient' } }])).toBe(1);
  });
});

describe('describeChange', () => {
  it('reads plainly', () => {
    expect(describeChange({ kind: 'threshold', newThreshold: 3 })).toBe('Require 3 approvals');
    expect(describeChange({ kind: 'remove', oldAddress: A })).toContain('Remove 0x1111');
  });
});
