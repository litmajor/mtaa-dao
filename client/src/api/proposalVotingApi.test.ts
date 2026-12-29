import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockApiRequest } = vi.hoisted(() => ({ mockApiRequest: vi.fn() }));
vi.mock('../lib/queryClient', () => ({ apiRequest: mockApiRequest }));

import { submitProposalVote } from './proposalVotingApi';

describe('proposal voting API contract', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    ['for', 'yes'],
    ['against', 'no'],
    ['abstain', 'abstain'],
  ] as const)('maps the %s choice to the DAO vote contract', async (choice, vote) => {
    await submitProposalVote('dao-1', 'proposal-1', choice);

    expect(mockApiRequest).toHaveBeenCalledWith(
      'POST',
      '/api/v1/daos/dao-1/proposals/proposal-1/vote',
      { vote }
    );
  });
});
