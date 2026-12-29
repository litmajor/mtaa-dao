import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { ethers } from 'ethers';

const state = {
  userId: 'user-admin',
  memberships: new Map<string, any>(),
  daos: new Map<string, any>(),
  settings: new Map<string, any>(),
  vaults: new Map<string, any>(),
  txs: [] as any[],
};

const { mockDb, mockVerifyOnChain } = vi.hoisted(() => {
  return {
    mockVerifyOnChain: vi.fn(),
    mockDb: {
      select: vi.fn(),
      insert: vi.fn(),
      update: vi.fn(),
      transaction: vi.fn(),
    },
  };
});

vi.mock('../auth', () => ({
  authenticate: (req: any, _res: any, next: any) => {
    req.user = { id: state.userId, walletAddress: '0x9999999999999999999999999999999999999999' };
    next();
  },
}));

vi.mock('../middleware/rateLimit', () => ({
  rateLimitPerUser: () => (_req: any, _res: any, next: any) => next(),
}));

vi.mock('../services/auditConsolidated', () => ({
  logConsolidatedAuditEvent: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../services/vault/vault-deployment-verifier', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/vault/vault-deployment-verifier')>();
  return {
    ...actual,
    verifyOnChainVaultDeployment: mockVerifyOnChain,
    resolveExpectedFactoryAddress: vi.fn((type: string) =>
      type === 'yield' ? '0x1111111111111111111111111111111111111111' : '0x2222222222222222222222222222222222222222',
    ),
  };
});

vi.mock('../services/vault/maono-vault-reconciliation', () => ({
  reconcileMaonoVault: vi.fn().mockResolvedValue({
    vaultId: 'v-1',
    contractAddress: null,
    chainId: 42220,
    freshnessState: 'unavailable',
    lastVerifiedBlock: null,
    lastVerifiedAt: null,
    discrepancies: [],
    accounting: {
      currentNav: '0',
      userPositionNav: '0',
      totalVaultNav: '0',
      netContributedCapital: '0',
      redeemableAssets: '0',
    },
  }),
  indexMaonoVaultEvents: vi.fn(),
}));

function collectPrimitiveValues(node: unknown, seen = new WeakSet<object>(), out: string[] = []): string[] {
  if (node === null || node === undefined) return out;
  if (typeof node === 'string' || typeof node === 'number' || typeof node === 'boolean') {
    out.push(String(node));
    return out;
  }
  if (typeof node === 'object') {
    if (seen.has(node)) return out;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const item of node) collectPrimitiveValues(item, seen, out);
    } else {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        if (k === 'table') continue;
        collectPrimitiveValues(v, seen, out);
      }
    }
  }
  return out;
}

function buildSelectBuilder(table: any) {
  let limitVal = 100;
  let filterParams: any[] = [];
  const builder: any = {
    from: (t: any) => {
      table = t;
      return builder;
    },
    where: (...args: any[]) => {
      filterParams = args;
      return builder;
    },
    for: () => builder,
    orderBy: () => builder,
    limit: (n: number) => {
      limitVal = n;
      return builder;
    },
    then: (resolve: (val: any[]) => void) => {
      const tableName = table?.[Symbol.for('drizzle:Name')] || '';
      let rows: any[] = [];
      if (tableName === 'dao_memberships') {
        rows = Array.from(state.memberships.values());
      } else if (tableName === 'daos') {
        rows = Array.from(state.daos.values());
      } else if (tableName === 'dao_settings') {
        rows = Array.from(state.settings.values());
      } else if (tableName === 'vaults') {
        rows = Array.from(state.vaults.values());
      } else if (tableName === 'vault_transactions') {
        rows = state.txs;
      } else if (tableName === 'users') {
        rows = [{ id: state.userId, walletAddress: '0x9999999999999999999999999999999999999999' }];
      }
      const vals = collectPrimitiveValues(filterParams).join(' ');
      if (tableName === 'dao_memberships') {
        rows = rows.filter((r) => vals.includes(r.daoId) && vals.includes(r.userId));
      } else if (tableName === 'daos') {
        rows = rows.filter((r) => vals.includes(r.id));
      } else if (tableName === 'dao_settings') {
        rows = rows.filter((r) => vals.includes(r.daoId));
      } else if (tableName === 'vaults') {
        if (builder._isCount) {
          return resolve([{ count: rows.filter((r) => vals.includes(r.daoId)).length }]);
        }
        const addrMatch = filterParams && /\b0x[a-fA-F0-9]{40}\b/.test(vals);
        if (addrMatch) {
          rows = rows.filter((r) => r.address && vals.includes(r.address) && !vals.includes(r.id));
        } else {
          rows = rows.filter(
            (r) => vals.includes(r.id) || vals.includes(r.daoId) || vals.includes(r.treasuryId),
          );
        }
      }
      return resolve(rows.slice(0, limitVal));
    },
  };
  return builder;
}

vi.mock('../db', () => ({ db: mockDb }));
vi.mock('../storage', () => ({ db: mockDb }));

import treasuryVaultsRouter from '../routes/v1/daos/_daoId/treasury/vaults';
import { daoMembershipGuard } from '../routes/v1/daos/_daoId/treasury/security';

describe('Okedi DAO Investment Vault Routes & Scoping', () => {
  const daoA = '11111111-1111-4111-8111-111111111111';
  const daoB = '22222222-2222-4222-8222-222222222222';
  const treasuryA = '0x4444444444444444444444444444444444444444';
  const controllerA = '0x3333333333333333333333333333333333333333';
  const vaultAddrA = '0x5555555555555555555555555555555555555555';
  const txHashA = '0x' + 'aa'.repeat(32);

  let app: express.Express;

  beforeEach(() => {
    state.userId = 'user-admin';
    state.memberships.clear();
    state.daos.clear();
    state.settings.clear();
    state.vaults.clear();
    state.txs = [];
    mockVerifyOnChain.mockReset();

    state.daos.set(daoA, { id: daoA, chamaTreasuryAddress: treasuryA });
    state.daos.set(daoB, { id: daoB, chamaTreasuryAddress: null });
    state.settings.set(`${daoA}:ctrl`, {
      daoId: daoA,
      settingKey: 'dao_vault_controller',
      settingValue: { address: controllerA },
    });

    state.memberships.set(`${daoA}:user-admin`, {
      daoId: daoA,
      userId: 'user-admin',
      role: 'admin',
      status: 'approved',
      isBanned: false,
      isAdmin: true,
      isElder: false,
    });
    state.memberships.set(`${daoA}:user-member`, {
      daoId: daoA,
      userId: 'user-member',
      role: 'member',
      status: 'approved',
      isBanned: false,
      isAdmin: false,
      isElder: false,
    });
    state.memberships.set(`${daoA}:user-pending`, {
      daoId: daoA,
      userId: 'user-pending',
      role: 'admin',
      status: 'pending',
      isBanned: false,
      isAdmin: true,
      isElder: false,
    });
    state.memberships.set(`${daoA}:user-banned`, {
      daoId: daoA,
      userId: 'user-banned',
      role: 'admin',
      status: 'approved',
      isBanned: true,
      isAdmin: true,
      isElder: false,
    });
    state.memberships.set(`${daoB}:user-daoB-admin`, {
      daoId: daoB,
      userId: 'user-daoB-admin',
      role: 'admin',
      status: 'approved',
      isBanned: false,
      isAdmin: true,
      isElder: false,
    });

    mockDb.select.mockImplementation((cols?: any) => {
      const b = buildSelectBuilder(null);
      if (cols && typeof cols === 'object' && 'count' in cols) b._isCount = true;
      return b;
    });
    mockDb.insert.mockImplementation((table: any) => ({
      values: (val: any) => ({
        returning: async () => {
          const tableName = table?.[Symbol.for('drizzle:Name')] || '';
          if (tableName === 'vaults') {
            const id = val.id || 'vault-dao-a-1';
            const row = { ...val, id, createdAt: new Date(), updatedAt: new Date() };
            state.vaults.set(id, row);
            return [row];
          }
          return [val];
        },
      }),
    }));
    mockDb.update.mockImplementation(() => ({
      set: (patch: any) => ({
        where: () => ({
          returning: async () => {
            const first = Array.from(state.vaults.values())[0];
            if (!first) return [];
            const updated = { ...first, ...patch };
            state.vaults.set(first.id, updated);
            return [updated];
          },
        }),
      }),
    }));
    mockDb.transaction.mockImplementation(async (fn: any) => fn(mockDb));

    app = express();
    app.use(express.json());
    app.use((req: any, _res, next) => {
      req.user = { id: state.userId, walletAddress: '0x9999999999999999999999999999999999999999' };
      next();
    });
    app.use('/api/v1/daos/:daoId/treasury/vaults', daoMembershipGuard, treasuryVaultsRouter);
  });

  it('allows DAO admin creation, enforces pending deployment & null NAV, and rejects non-admin/pending/banned', async () => {
    // Ordinary member rejected
    state.userId = 'user-member';
    const memberRes = await request(app)
      .post(`/api/v1/daos/${daoA}/treasury/vaults`)
      .send({ name: 'Member Try', vaultType: 'yield', currency: 'cUSD', chainId: 42220 });
    expect(memberRes.status).toBe(403);

    // Pending & banned rejected at daoMembershipGuard
    for (const badUser of ['user-pending', 'user-banned']) {
      state.userId = badUser;
      const badRes = await request(app)
        .post(`/api/v1/daos/${daoA}/treasury/vaults`)
        .send({ name: 'Bad Try', vaultType: 'yield', currency: 'cUSD', chainId: 42220 });
      expect(badRes.status).toBe(403);
    }

    // DAO B without ChamaTreasury is blocked
    state.userId = 'user-daoB-admin';
    const noTreasuryRes = await request(app)
      .post(`/api/v1/daos/${daoB}/treasury/vaults`)
      .send({
        name: 'No Treasury',
        vaultType: 'yield',
        currency: 'cUSD',
        chainId: 42220,
        daoOwnerAddress: controllerA,
      });
    expect(noTreasuryRes.status).toBe(400);

    // DAO A admin succeeds -> DEPLOYMENT_PENDING, isActive: false, server-derived controller/treasury
    state.userId = 'user-admin';
    const okRes = await request(app)
      .post(`/api/v1/daos/${daoA}/treasury/vaults`)
      .send({
        name: 'Chama Growth',
        vaultType: 'yield',
        currency: 'cUSD',
        chainId: 42220,
        deploymentRef: ethers.keccak256(ethers.toUtf8Bytes('ref-1')),
      });
    expect(okRes.status).toBe(201);
    expect(okRes.body.status).toBe('DEPLOYMENT_PENDING');
    expect(okRes.body.vault.isActive).toBe(false);
    expect(okRes.body.vault.beneficiaryTreasuryAddress).toBe(treasuryA);
    expect(okRes.body.vault.vaultOwnerAddress).toBe(controllerA);

    // Unverified vault does NOT show 0 NAV — returns null
    const listRes = await request(app).get(`/api/v1/daos/${daoA}/treasury/vaults`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.vaults[0].nav).toBeNull();
    expect(listRes.body.vaults[0].deploymentVerified).toBe(false);
  });

  it('isolates DAO A from DAO B and supports confirm-deployment + retry recovery', async () => {
    state.userId = 'user-admin';
    const createRes = await request(app)
      .post(`/api/v1/daos/${daoA}/treasury/vaults`)
      .send({ name: 'Chama Growth', vaultType: 'yield', currency: 'cUSD', chainId: 42220 });
    const vaultId = createRes.body.vaultId;

    // DAO B admin cannot confirm or fail DAO A's vault
    state.userId = 'user-daoB-admin';
    const crossConfirm = await request(app)
      .post(`/api/v1/daos/${daoB}/treasury/vaults/${vaultId}/confirm-deployment`)
      .send({ contractAddress: vaultAddrA, deploymentTxHash: txHashA });
    expect(crossConfirm.status).toBe(403);

    // Fail and retry recovery
    state.userId = 'user-admin';
    const failRes = await request(app)
      .post(`/api/v1/daos/${daoA}/treasury/vaults/${vaultId}/fail-deployment`)
      .send({ reason: 'User rejected wallet', retry: false });
    expect(failRes.status).toBe(200);
    expect(failRes.body.vault.status).toBe('DEPLOYMENT_FAILED');

    const retryRes = await request(app)
      .post(`/api/v1/daos/${daoA}/treasury/vaults/${vaultId}/fail-deployment`)
      .send({ retry: true });
    expect(retryRes.status).toBe(200);
    expect(retryRes.body.vault.status).toBe('DEPLOYMENT_PENDING');

    // Confirm deployment activates vault only after verifier succeeds
    mockVerifyOnChain.mockResolvedValue({
      verified: true,
      chainId: 42220,
      factoryAddress: '0x1111111111111111111111111111111111111111',
      contractAddress: vaultAddrA,
      deploymentTxHash: txHashA,
      onChainOwner: controllerA,
      onChainAsset: '0x765de816845861e75a25fca122bb6898b8b1282a',
      blockNumber: 123,
    });
    const confirmRes = await request(app)
      .post(`/api/v1/daos/${daoA}/treasury/vaults/${vaultId}/confirm-deployment`)
      .send({ contractAddress: vaultAddrA, deploymentTxHash: txHashA, chainId: 42220 });
    expect(confirmRes.status).toBe(200);
    expect(confirmRes.body.vault.status).toBe('ACTIVE');
    expect(confirmRes.body.vault.isActive).toBe(true);
  });
});
