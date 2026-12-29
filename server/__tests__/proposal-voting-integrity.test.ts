import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  db: {
    transaction: vi.fn(),
  },
  tx: {
    select: vi.fn(),
    insert: vi.fn(),
    update: vi.fn(),
  },
  proposal: null as Record<string, any> | null,
  memberships: [] as Record<string, any>[],
  votes: [] as Record<string, any>[],
  claims: [] as Record<string, any>[],
  transactionTail: Promise<void>,
}));

vi.mock('../db', () => ({ db: state.db }));

import { anonymousVoteClaims, daoMemberships, proposals, votes } from '../../shared/schema';
import { recordProposalVote } from '../services/proposalVotingIntegrity';

const DAO_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_DAO_ID = '22222222-2222-4222-8222-222222222222';
const PROPOSAL_ID = '33333333-3333-4333-8333-333333333333';

function createTransactionMock() {
  state.tx.select.mockImplementation(() => {
    let table: unknown;
    return {
      from: vi.fn((selectedTable: unknown) => {
        table = selectedTable;
        return {
          where: vi.fn(() => ({
            for: vi.fn(() => ({
              limit: vi.fn(async () => table === proposals && state.proposal ? [state.proposal] : []),
            })),
            limit: vi.fn(async () => {
              if (table === proposals && state.proposal) return [state.proposal];
              if (table === daoMemberships) return state.memberships.slice(0, 1);
              if (table === votes) return state.votes.filter((vote) => vote.userId === 'guest').slice(0, 1);
              return [];
            }),
          })),
        };
      }),
    };
  });

  state.tx.insert.mockImplementation((table: unknown) => ({
    values: (value: Record<string, any>) => ({
      onConflictDoNothing: () => ({
        returning: async () => {
          if (table === votes) {
            if (
              value.userId !== null &&
              state.votes.some((vote) => vote.proposalId === value.proposalId && vote.userId === value.userId)
            ) return [];
            const inserted = { id: `vote-${state.votes.length + 1}`, ...value };
            state.votes.push(inserted);
            return [inserted];
          }

          if (table === anonymousVoteClaims) {
            if (state.claims.some((claim) =>
              claim.proposalId === value.proposalId && claim.voterKey === value.voterKey
            )) return [];
            const inserted = { id: `claim-${state.claims.length + 1}`, ...value };
            state.claims.push(inserted);
            return [inserted];
          }

          return [];
        },
      }),
    }),
  }));

  state.tx.update.mockImplementation(() => ({
    set: (values: Record<string, unknown>) => ({
      where: async () => {
        for (const field of ['yesVotes', 'noVotes', 'abstainVotes', 'forVotes', 'againstVotes']) {
          if (field in values && state.proposal) {
            state.proposal[field] = Number(state.proposal[field] || 0) + 1;
          }
        }
        if ('pollOptions' in values && state.proposal) {
          state.proposal.pollOptions = values.pollOptions;
        }
        return [];
      },
    }),
  }));
}

describe('proposal voting integrity', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('JWT_SECRET', 'test-vote-signing-key');
    state.proposal = {
      id: PROPOSAL_ID,
      daoId: DAO_ID,
      status: 'active',
      voteStartTime: new Date(Date.now() - 60_000),
      voteEndTime: new Date(Date.now() + 60_000),
      yesVotes: 0,
      noVotes: 0,
      abstainVotes: 0,
    };
    state.memberships = [{
      daoId: DAO_ID,
      userId: 'member-1',
      status: 'approved',
      isBanned: false,
    }];
    state.votes = [];
    state.claims = [];
    state.transactionTail = Promise.resolve();
    createTransactionMock();

    state.db.transaction.mockImplementation(async (callback: (tx: unknown) => Promise<unknown>) => {
      const previous = state.transactionTail;
      let release = () => undefined;
      state.transactionTail = new Promise<void>((resolve) => { release = resolve; });
      await previous;

      const proposalSnapshot = state.proposal ? { ...state.proposal } : null;
      const voteSnapshot = state.votes.map((vote) => ({ ...vote }));
      const claimSnapshot = state.claims.map((claim) => ({ ...claim }));
      try {
        return await callback(state.tx);
      } catch (error) {
        state.proposal = proposalSnapshot;
        state.votes = voteSnapshot;
        state.claims = claimSnapshot;
        throw error;
      } finally {
        release();
      }
    });
  });

  it('records one eligible vote and updates its tally', async () => {
    await recordProposalVote({ proposalId: PROPOSAL_ID, daoId: DAO_ID, userId: 'member-1', voteType: 'yes' });

    expect(state.votes).toHaveLength(1);
    expect(state.proposal?.yesVotes).toBe(1);
  });

  it('rejects duplicate submissions without incrementing the tally twice', async () => {
    const input = { proposalId: PROPOSAL_ID, userId: 'member-1', voteType: 'yes' };
    await recordProposalVote(input);
    await expect(recordProposalVote(input)).rejects.toMatchObject({ code: 'duplicate_vote' });

    expect(state.votes).toHaveLength(1);
    expect(state.proposal?.yesVotes).toBe(1);
  });

  it('serializes concurrent duplicate submissions to one accepted vote', async () => {
    const input = { proposalId: PROPOSAL_ID, userId: 'member-1', voteType: 'yes' };
    const results = await Promise.allSettled([
      recordProposalVote(input),
      recordProposalVote(input),
    ]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect(state.votes).toHaveLength(1);
    expect(state.proposal?.yesVotes).toBe(1);
  });

  it('allows different eligible members to vote', async () => {
    const secondMembership = {
      daoId: DAO_ID,
      userId: 'member-2',
      status: 'approved',
      isBanned: false,
    };

    await recordProposalVote({ proposalId: PROPOSAL_ID, userId: 'member-1', voteType: 'yes' });
    state.memberships = [secondMembership];
    await recordProposalVote({ proposalId: PROPOSAL_ID, userId: 'member-2', voteType: 'no' });

    expect(state.votes).toHaveLength(2);
    expect(state.proposal?.yesVotes).toBe(1);
    expect(state.proposal?.noVotes).toBe(1);
  });

  it('rejects an ineligible voter', async () => {
    state.memberships = [];

    await expect(recordProposalVote({
      proposalId: PROPOSAL_ID,
      userId: 'pending-member',
      voteType: 'yes',
    })).rejects.toMatchObject({ code: 'membership_required' });

    expect(state.votes).toHaveLength(0);
  });

  it('deduplicates anonymous ballots without storing the voter identity on the ballot', async () => {
    const input = {
      proposalId: PROPOSAL_ID,
      userId: 'member-1',
      voteType: 'yes',
      isAnonymous: true,
    };
    await recordProposalVote(input);
    await expect(recordProposalVote(input)).rejects.toMatchObject({ code: 'duplicate_vote' });

    expect(state.votes).toHaveLength(1);
    expect(state.votes[0].userId).toBeNull();
    expect(state.claims).toHaveLength(1);
    expect(state.claims[0]).not.toHaveProperty('userId');
    expect(state.claims[0]).not.toHaveProperty('voteId');
  });

  it('rejects legacy anonymous ballots that cannot be safely deduplicated', async () => {
    state.votes.push({ id: 'legacy-vote', proposalId: PROPOSAL_ID, userId: 'guest' });

    await expect(recordProposalVote({
      proposalId: PROPOSAL_ID,
      userId: 'member-1',
      voteType: 'yes',
      isAnonymous: true,
    })).rejects.toMatchObject({ code: 'legacy_anonymous_ballots_unresolved' });

    expect(state.votes).toHaveLength(1);
    expect(state.claims).toHaveLength(0);
  });

  it('rejects votes outside the voting window and across DAO boundaries', async () => {
    state.proposal = { ...state.proposal, voteEndTime: new Date(Date.now() - 1_000) };
    await expect(recordProposalVote({
      proposalId: PROPOSAL_ID,
      userId: 'member-1',
      voteType: 'yes',
    })).rejects.toMatchObject({ code: 'voting_closed' });

    state.proposal = {
      ...state.proposal,
      voteEndTime: new Date(Date.now() + 60_000),
    };
    await expect(recordProposalVote({
      proposalId: PROPOSAL_ID,
      daoId: OTHER_DAO_ID,
      userId: 'member-1',
      voteType: 'yes',
    })).rejects.toMatchObject({ code: 'proposal_not_found' });

    expect(state.votes).toHaveLength(0);
  });

});
