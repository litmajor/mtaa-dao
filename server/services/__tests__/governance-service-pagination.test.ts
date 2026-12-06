import { afterEach, describe, expect, it, vi } from 'vitest';

describe('getGovernanceLeaderboard pagination', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('returns distinct pages with ranks continuing across offsets in memory mode', async () => {
    vi.stubEnv('GOVERNANCE_SERVICE_USE_MEMORY', 'true');
    vi.resetModules();
    const {
      addDAOMember,
      createDAO,
      getGovernanceLeaderboard,
    } = await import('../governance-service');

    const dao = await createDAO(
      'Pagination test DAO',
      undefined,
      'founder',
      'community',
      'local',
      '',
      '',
      7,
      50,
      50
    );
    for (let index = 0; index < 4; index += 1) {
      await addDAOMember(dao.id, `wallet-${index}`, 'member', '1', '1');
    }

    const firstPage = await getGovernanceLeaderboard(dao.id, 2, 0);
    const secondPage = await getGovernanceLeaderboard(dao.id, 2, 2);

    expect(firstPage.map((member) => member.rank)).toEqual([1, 2]);
    expect(secondPage.map((member) => member.rank)).toEqual([3, 4]);
    expect(firstPage.map((member) => member.userId)).not.toEqual(
      secondPage.map((member) => member.userId)
    );
  });
});
