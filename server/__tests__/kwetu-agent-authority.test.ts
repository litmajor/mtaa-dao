import { describe, it, expect, vi, beforeEach } from 'vitest';

const kwetuExecute = vi.fn();
const getPending = vi.fn();
const consumePending = vi.fn();
const createProposal = vi.fn();
let memberRows: any[] = [{ id: 'm1' }];

vi.mock('../core/kwetu', () => ({ kwetu: { execute: (...a: any[]) => kwetuExecute(...a) } }));
vi.mock('../storage', () => ({ storage: { createProposal: (...a: any[]) => createProposal(...a), createVote: vi.fn(), createAuditLog: vi.fn() } }));
vi.mock('../db', () => ({ db: { select: () => ({ from: () => ({ where: () => ({ limit: async () => memberRows }) }) }) } }));
vi.mock('../../shared/schema', () => ({ daoMemberships: { daoId: 'daoId', userId: 'userId' } }));
vi.mock('drizzle-orm', () => ({ eq: vi.fn(), and: vi.fn() }));
vi.mock('../services/pendingActionService', () => ({
  pendingActionService: { getPendingAction: (...a: any[]) => getPending(...a), consumePendingAction: (...a: any[]) => consumePending(...a) },
}));
vi.mock('../utils/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { kwetuService } from '../services/kwetuService';

const action = (over: Record<string, any> = {}) => ({
  token: 't1', userId: 'alice', daoId: 'dao1', actionType: 'withdraw',
  payload: { recipient: '0x000000000000000000000000000000000000dEaD', amount: '1000' }, ...over,
});
function stage(a: any) { getPending.mockResolvedValue(a); consumePending.mockResolvedValue(a); }

describe('agent-prepared actions and authority', () => {
  beforeEach(() => { vi.clearAllMocks(); memberRows = [{ id: 'm1' }]; });

  it('never executes a withdrawal, even for the owner who is a DAO member, and does not burn the token', async () => {
    stage(action());
    await expect(kwetuService.safeExecuteAction('t1', 'alice')).rejects.toMatchObject({ code: 'AGENT_EXECUTION_NOT_AUTHORIZED' });
    expect(kwetuExecute).not.toHaveBeenCalled();
    expect(consumePending).not.toHaveBeenCalled();
  });

  it('refuses open_withdrawal the same way', async () => {
    stage(action({ actionType: 'open_withdrawal' }));
    await expect(kwetuService.safeExecuteAction('t1', 'alice')).rejects.toMatchObject({ code: 'AGENT_EXECUTION_NOT_AUTHORIZED' });
    expect(kwetuExecute).not.toHaveBeenCalled();
  });

  it('refuses a token prepared for a different user', async () => {
    stage(action({ actionType: 'create_proposal' }));
    await expect(kwetuService.safeExecuteAction('t1', 'mallory')).rejects.toMatchObject({ code: 'NOT_ACTION_OWNER' });
    expect(createProposal).not.toHaveBeenCalled();
    expect(consumePending).not.toHaveBeenCalled();
  });

  it('fails closed when the action has no DAO', async () => {
    stage(action({ actionType: 'create_proposal', daoId: undefined }));
    await expect(kwetuService.safeExecuteAction('t1', 'alice')).rejects.toMatchObject({ code: 'DAO_REQUIRED' });
    expect(createProposal).not.toHaveBeenCalled();
  });

  it('refuses a non-member', async () => {
    memberRows = [];
    stage(action({ actionType: 'create_proposal' }));
    await expect(kwetuService.safeExecuteAction('t1', 'alice')).rejects.toThrow(/membership/);
    expect(createProposal).not.toHaveBeenCalled();
  });

  it('still lets the owning member run a non-money action', async () => {
    stage(action({ actionType: 'create_proposal', payload: { title: 'x' } }));
    createProposal.mockResolvedValue({ id: 'p1' });
    await expect(kwetuService.safeExecuteAction('t1', 'alice')).resolves.toEqual({ id: 'p1' });
  });

  it('re-checks ownership on the claimed action (token swapped between check and claim)', async () => {
    getPending.mockResolvedValue(action({ actionType: 'create_proposal' }));
    consumePending.mockResolvedValue(action({ actionType: 'create_proposal', userId: 'someone-else' }));
    await expect(kwetuService.safeExecuteAction('t1', 'alice')).rejects.toMatchObject({ code: 'NOT_ACTION_OWNER' });
    expect(createProposal).not.toHaveBeenCalled();
  });
});
