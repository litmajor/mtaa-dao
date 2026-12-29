import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

const {
  mockPoolQuery,
  mockUserFindFirst,
  mockUserBalancesFindMany,
  mockWalletTransactionsFindMany,
  mockDaoMembershipsFindMany,
  mockProposalsFindMany,
  mockVotesFindMany,
  mockDaosFindFirst,
  mockTreasuryGetBalance,
} = vi.hoisted(() => ({
  mockPoolQuery: vi.fn(),
  mockUserFindFirst: vi.fn(),
  mockUserBalancesFindMany: vi.fn(),
  mockWalletTransactionsFindMany: vi.fn(),
  mockDaoMembershipsFindMany: vi.fn(),
  mockProposalsFindMany: vi.fn(),
  mockVotesFindMany: vi.fn(),
  mockDaosFindFirst: vi.fn(),
  mockTreasuryGetBalance: vi.fn(),
}));

vi.mock('../auth', () => ({
  isAuthenticated: (req: any, _res: any, next: any) => {
    req.user = { id: 'user-1', claims: { sub: 'user-1' } };
    next();
  },
}));

vi.mock('../db', () => ({
  db: {
    query: {
      users: { findFirst: mockUserFindFirst },
      userBalances: { findMany: mockUserBalancesFindMany },
      walletTransactions: { findMany: mockWalletTransactionsFindMany },
      daoMemberships: { findMany: mockDaoMembershipsFindMany },
      proposals: { findMany: mockProposalsFindMany },
      votes: { findMany: mockVotesFindMany },
      daos: { findFirst: mockDaosFindFirst },
    },
  },
  pool: { query: mockPoolQuery },
}));

vi.mock('../storage', () => ({
  db: {
    query: {
      users: { findFirst: mockUserFindFirst },
      userBalances: { findMany: mockUserBalancesFindMany },
      walletTransactions: { findMany: mockWalletTransactionsFindMany },
      daoMemberships: { findMany: mockDaoMembershipsFindMany },
      proposals: { findMany: mockProposalsFindMany },
      votes: { findMany: mockVotesFindMany },
      daos: { findFirst: mockDaosFindFirst },
    },
  },
}));

vi.mock('../services/treasuryService', () => ({
  default: { getBalance: mockTreasuryGetBalance },
  TreasuryService: { getBalance: mockTreasuryGetBalance },
}));

import dashboardRouter from '../routes/dashboard';
import { getUserDAOsHandler } from '../api/week1_dashboard';

const VALID_DAO_A = '11111111-1111-4111-8111-111111111111';
const VALID_DAO_B = '22222222-2222-4222-8222-222222222222';
const NONEXISTENT_DAO = '33333333-3333-4333-8333-333333333333';

function createTestApp() {
  const app = express();
  app.use(express.json());
  app.get('/api/week1/users/my-daos', (req: any, res: any) => {
    req.user = { id: 'user-1' };
    return getUserDAOsHandler(req, res);
  });
  app.use('/api', dashboardRouter);
  return app;
}

describe('Phase 4 Stage 4.1 — Backend membership and strict DAO scope', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUserFindFirst.mockResolvedValue({
      id: 'user-1',
      name: 'Alice',
      createdAt: new Date('2025-01-01T00:00:00Z'),
    });
    mockUserBalancesFindMany.mockResolvedValue([]);
    mockWalletTransactionsFindMany.mockResolvedValue([]);
    mockProposalsFindMany.mockResolvedValue([]);
    mockVotesFindMany.mockResolvedValue([]);
    mockPoolQuery.mockResolvedValue({ rows: [{ count: 0, total: 0 }] });
    mockTreasuryGetBalance.mockResolvedValue({ total: '100.00' });
  });

  it('filters getUserDAOsHandler to approved, non-banned memberships only', async () => {
    mockPoolQuery
      .mockResolvedValueOnce({
        rows: [
          {
            id: VALID_DAO_A,
            name: 'Approved DAO',
            description: 'Active',
            imageUrl: null,
            createdAt: new Date().toISOString(),
            userRole: 'member',
            userStatus: 'approved',
            joinedAt: new Date().toISOString(),
            isPrimary: false,
            memberCount: 5,
            treasuryUSD: 500,
          },
        ],
      })
      .mockResolvedValueOnce({ rows: [{ total: 1 }] });

    const app = createTestApp();
    const res = await request(app).get('/api/week1/users/my-daos');

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.daos).toHaveLength(1);
    expect(res.body.data.daos[0].id).toBe(VALID_DAO_A);

    const listSql = String(mockPoolQuery.mock.calls[0][0]);
    expect(listSql).toContain("status = 'approved'");
    expect(listSql).toContain('COALESCE(is_banned, false) = false');

    const countSql = String(mockPoolQuery.mock.calls[1][0]);
    expect(countSql).toContain("status = 'approved'");
    expect(countSql).toContain('COALESCE(is_banned, false) = false');
  });

  it('scopes GET /api/dashboard/okedi to explicit valid approved DAO ID', async () => {
    mockDaoMembershipsFindMany.mockResolvedValue([
      {
        daoId: VALID_DAO_A,
        userId: 'user-1',
        role: 'member',
        status: 'approved',
        isBanned: false,
        dao: { id: VALID_DAO_A, name: 'DAO A', description: '', memberCount: 4 },
      },
      {
        daoId: VALID_DAO_B,
        userId: 'user-1',
        role: 'admin',
        status: 'approved',
        isBanned: false,
        dao: { id: VALID_DAO_B, name: 'DAO B', description: '', memberCount: 9 },
      },
    ]);
    mockProposalsFindMany.mockResolvedValueOnce([
      {
        id: 'proposal-1',
        daoId: VALID_DAO_B,
        title: 'Approve community budget',
        description: 'Budget proposal',
        proposalType: 'budget',
        status: 'active',
        quorumRequired: 7,
        yesVotes: 3,
        noVotes: 1,
        abstainVotes: 2,
        proposerId: 'user-2',
        createdAt: new Date('2026-01-01T00:00:00Z'),
        voteStartTime: new Date('2026-01-01T00:00:00Z'),
        voteEndTime: new Date('2027-01-01T00:00:00Z'),
        dao: { name: 'DAO B' },
      },
    ]);

    const app = createTestApp();
    const res = await request(app).get(`/api/dashboard/okedi?daoId=${VALID_DAO_B}`);

    expect(res.status).toBe(200);
    expect(res.body.selectedDaoId).toBe(VALID_DAO_B);
    expect(res.body.memberCount).toBe(9);
    expect(res.body.treasuryExposure).toBe(100);
    expect(mockTreasuryGetBalance).toHaveBeenCalledTimes(1);
    expect(mockTreasuryGetBalance).toHaveBeenCalledWith(VALID_DAO_B);
    expect(res.body.activeProposals).toEqual([
      expect.objectContaining({
        id: 'proposal-1',
        daoId: VALID_DAO_B,
        status: 'active',
        votesRequired: 7,
        currentVotes: 6,
        currentVotesBreakdown: { for: 3, against: 1, abstain: 2 },
        type: 'budget',
        createdBy: 'user-2',
        votingStartsAt: '2026-01-01T00:00:00.000Z',
        votingEndsAt: '2027-01-01T00:00:00.000Z',
      }),
    ]);
  });

  it('does not infer a DAO or aggregate community data when daoId is omitted', async () => {
    mockDaoMembershipsFindMany.mockResolvedValue([
      {
        daoId: VALID_DAO_A,
        userId: 'user-1',
        role: 'member',
        status: 'approved',
        isBanned: false,
        dao: { id: VALID_DAO_A, name: 'DAO A', description: '', memberCount: 4 },
      },
      {
        daoId: VALID_DAO_B,
        userId: 'user-1',
        role: 'admin',
        status: 'approved',
        isBanned: false,
        dao: { id: VALID_DAO_B, name: 'DAO B', description: '', memberCount: 9 },
      },
    ]);

    const app = createTestApp();
    const res = await request(app).get('/api/dashboard/okedi');

    expect(res.status).toBe(200);
    expect(res.body.daoCount).toBe(2);
    expect(res.body.selectedDaoId).toBeUndefined();
    expect(res.body.memberCount).toBeUndefined();
    expect(res.body.treasuryExposure).toBeUndefined();
    expect(res.body.governanceStats.daoMemberCount).toBe(2);
    expect(res.body.myDAOs).toHaveLength(2);
    expect(res.body.myDAOs.every((dao: { treasuryBalance?: number }) => dao.treasuryBalance === undefined)).toBe(true);
    expect(res.body.activeProposals).toEqual([]);
    expect(mockProposalsFindMany).not.toHaveBeenCalled();
    expect(mockTreasuryGetBalance).not.toHaveBeenCalled();
  });

  it('returns an error instead of a fabricated empty dashboard when a source query fails', async () => {
    mockUserFindFirst.mockRejectedValueOnce(new Error('database unavailable'));

    const app = createTestApp();
    const res = await request(app).get('/api/dashboard/okedi');

    expect(res.status).toBe(500);
    expect(res.body.error).toBe('Internal server error');
  });

  it('returns 400 INVALID_DAO_ID for malformed explicit daoId', async () => {
    const app = createTestApp();
    const res = await request(app).get('/api/dashboard/okedi?daoId=not-a-uuid');

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_DAO_ID');
  });

  it('returns 404 DAO_NOT_FOUND when explicit daoId does not exist', async () => {
    mockDaoMembershipsFindMany.mockResolvedValue([]);
    mockDaosFindFirst.mockResolvedValue(null);

    const app = createTestApp();
    const res = await request(app).get(`/api/dashboard/okedi?daoId=${NONEXISTENT_DAO}`);

    expect(res.status).toBe(404);
    expect(res.body.code).toBe('DAO_NOT_FOUND');
  });

  it('returns 403 NOT_DAO_MEMBER when DAO exists but user is not an active approved member (other user / pending / banned / revoked)', async () => {
    mockDaoMembershipsFindMany.mockResolvedValue([]);
    mockDaosFindFirst.mockResolvedValue({ id: VALID_DAO_B });

    const app = createTestApp();
    const res = await request(app).get(`/api/dashboard/okedi?daoId=${VALID_DAO_B}`);

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('NOT_DAO_MEMBER');
  });
});
