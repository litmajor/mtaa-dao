import { describe, expect, it } from 'vitest';
import { findOpenProposal } from './proposalVoting';
import type { ProposalInfo } from '../api/dashboardApi';

const now = new Date('2026-03-01T12:00:00Z');

function proposal(overrides: Partial<ProposalInfo> = {}): ProposalInfo {
  return {
    id: 'proposal-1',
    title: 'Community decision',
    status: 'active',
    votesFor: 0,
    votesAgainst: 0,
    deadline: '2026-03-02T12:00:00Z',
    daoId: 'dao-1',
    votingStartsAt: '2026-03-01T11:00:00Z',
    votingEndsAt: '2026-03-02T12:00:00Z',
    ...overrides,
  };
}

describe('findOpenProposal', () => {
  it('returns only an actual open proposal from the selected DAO', () => {
    const otherDao = proposal({ id: 'other-dao-proposal', daoId: 'dao-2' });
    const closed = proposal({ id: 'closed', votingEndsAt: '2026-03-01T12:00:00Z' });
    const notStarted = proposal({ id: 'not-started', votingStartsAt: '2026-03-01T13:00:00Z' });
    const active = proposal({ id: 'open' });

    expect(findOpenProposal([otherDao, closed, notStarted, active], 'dao-1', now.getTime())).toBe(active);
  });

  it('does not fabricate a proposal when none is open', () => {
    expect(findOpenProposal([], 'dao-1', now.getTime())).toBeUndefined();
    expect(findOpenProposal([proposal({ status: 'passed' })], 'dao-1', now.getTime())).toBeUndefined();
  });
});
