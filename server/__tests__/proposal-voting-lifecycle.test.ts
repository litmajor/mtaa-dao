import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

const state = vi.hoisted(() => ({
  db: {
    select: vi.fn(),
    insert: vi.fn(),
    update: vi.fn(),
  },
  recordVote: vi.fn(),
  memberships: [] as Record<string, any>[],
}));

vi.mock('../storage', () => ({ db: state.db }));
vi.mock('../db', () => ({ db: state.db }));
vi.mock('../services/memberStandingService', () => ({
  assertNotRestricted: vi.fn().mockResolvedValue(undefined),
  StandingError: class StandingError extends Error {},
}));
vi.mock('../middleware/rateLimiting', () => ({
  createRateLimiter: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../utils/logger', () => ({
  logger: { error: vi.fn() },
  Logger: class {
    info = vi.fn();
    warn = vi.fn();
    error = vi.fn();
  },
}));
vi.mock('../proposalExecutionService', () => ({ ProposalExecutionService: {} }));
vi.mock('../workers/emailWorker', () => ({ enqueueEmail: vi.fn() }));
vi.mock('../services/proposalVotingIntegrity', () => ({
  ProposalVoteError: class ProposalVoteError extends Error {
    constructor(message: string, readonly status: number, readonly code: string) {
      super(message);
    }
  },
  recordProposalVote: state.recordVote,
}));

import { daoMemberships, daos } from '../../shared/schema';
import proposalsRouter from '../routes/v1/daos/_daoId/proposals';
import { requireDAOMembership } from '../middleware/daoMembershipValidator';
import { ProposalVoteError } from '../services/proposalVotingIntegrity';

const DAO_ID = '11111111-1111-4111-8111-111111111111';
const PROPOSAL_ID = '33333333-3333-4333-8333-333333333333';

function createTestApp() {
  const app = express();
  app.use(express.json());
  app.use(
    '/api/v1/daos/:daoId/proposals',
    (req: any, _res, next) => {
      req.user = { id: 'member-1' };
      next();
    },
    requireDAOMembership,
    proposalsRouter
  );
  return app;
}

describe('DAO proposal voting lifecycle', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.memberships = [{
      daoId: DAO_ID,
      userId: 'member-1',
      status: 'approved',
      isBanned: false,
      role: 'member',
    }];
    state.recordVote.mockResolvedValue({ id: 'vote-1' });

    state.db.select.mockImplementation(() => {
      let table: unknown;
      const query: any = {
        from: vi.fn((selectedTable: unknown) => {
          table = selectedTable;
          return query;
        }),
        where: vi.fn(() => query),
        limit: vi.fn(async () => {
          if (table === daoMemberships) return state.memberships;
          if (table === daos) return [{ id: DAO_ID }];
          return [];
        }),
      };
      return query;
    });
  });

  it('records an eligible vote using the server-authoritative unit voting power', async () => {
    const response = await request(createTestApp())
      .post(`/api/v1/daos/${DAO_ID}/proposals/${PROPOSAL_ID}/vote`)
      .send({ vote: 'yes', votingPower: 500 });

    expect(response.status).toBe(200);
    expect(state.recordVote).toHaveBeenCalledWith({
      proposalId: PROPOSAL_ID,
      daoId: DAO_ID,
      userId: 'member-1',
      voteType: 'yes',
      isAnonymous: false,
    });
  });

  it('surfaces a closed voting window from the authoritative vote service', async () => {
    state.recordVote.mockRejectedValueOnce(
      new ProposalVoteError('Proposal is not accepting votes', 409, 'voting_closed')
    );
    const response = await request(createTestApp())
      .post(`/api/v1/daos/${DAO_ID}/proposals/${PROPOSAL_ID}/vote`)
      .send({ vote: 'yes' });

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('voting_closed');
  });

  it('does not disclose or query vote state for a proposal owned by another DAO', async () => {
    state.recordVote.mockRejectedValueOnce(
      new ProposalVoteError('Proposal not found', 404, 'proposal_not_found')
    );

    const response = await request(createTestApp())
      .post(`/api/v1/daos/${DAO_ID}/proposals/${PROPOSAL_ID}/vote`)
      .send({ vote: 'yes' });

    expect(response.status).toBe(404);
    expect(response.body.error).toBe('Proposal not found');
  });

  it('returns a conflict for a duplicate vote', async () => {
    state.recordVote.mockRejectedValueOnce(
      new ProposalVoteError('Already voted on this proposal', 409, 'duplicate_vote')
    );

    const response = await request(createTestApp())
      .post(`/api/v1/daos/${DAO_ID}/proposals/${PROPOSAL_ID}/vote`)
      .send({ vote: 'yes' });

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('duplicate_vote');
  });

  it('preserves the anonymous-vote request flag without exposing the voter identity', async () => {
    const response = await request(createTestApp())
      .post(`/api/v1/daos/${DAO_ID}/proposals/${PROPOSAL_ID}/vote`)
      .send({ vote: 'yes', isAnonymous: true });

    expect(response.status).toBe(200);
    expect(state.recordVote).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'member-1',
      isAnonymous: true,
    }));
    expect(response.body).not.toHaveProperty('userId');
  });

  it('requires an approved, non-banned DAO membership before voting', async () => {
    state.memberships = [];

    const response = await request(createTestApp())
      .post(`/api/v1/daos/${DAO_ID}/proposals/${PROPOSAL_ID}/vote`)
      .send({ vote: 'yes' });

    expect(response.status).toBe(403);
    expect(state.recordVote).not.toHaveBeenCalled();
  });
});
