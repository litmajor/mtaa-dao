import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../db', () => {
  const alertsStore: Array<Record<string, any>> = [];
  return {
    db: {
      select: vi.fn(),
    },
    pool: {
      query: vi.fn(async (sqlText: string, params: any[] = []) => {
        const sql = sqlText.trim();
        if (sql.startsWith('CREATE TABLE') || sql.startsWith('CREATE INDEX')) {
          return { rows: [] };
        }
        if (sql.startsWith('INSERT INTO yuki_alerts')) {
          const row = {
            id: params[0],
            user_id: params[1],
            symbol: params[2],
            type: params[3],
            message: params[4],
            threshold: params[5],
            metadata: JSON.parse(params[6] || '{}'),
            created_at: new Date(),
          };
          alertsStore.push(row);
          return { rows: [row] };
        }
        if (sql.startsWith('SELECT id, user_id, symbol')) {
          const [userId, symbol] = params;
          const rows = alertsStore.filter(
            (r) => r.user_id === userId && (!symbol || r.symbol === symbol)
          );
          return { rows };
        }
        if (sql.startsWith('DELETE FROM yuki_alerts')) {
          const [id, userId] = params;
          const idx = alertsStore.findIndex((r) => r.id === id && r.user_id === userId);
          if (idx === -1) return { rows: [] };
          const [removed] = alertsStore.splice(idx, 1);
          return { rows: [{ id: removed.id }] };
        }
        return { rows: [] };
      }),
    },
  };
});

vi.mock('../services/tokenBlacklist', () => ({
  isTokenBlacklisted: vi.fn().mockResolvedValue(false),
  areUserTokensRevoked: vi.fn().mockResolvedValue(false),
}));

vi.mock('../notificationService', () => ({
  notificationService: {
    createNotification: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('../services/pendingActionService', () => ({
  pendingActionService: {
    consumePendingAction: vi.fn(),
  },
}));

vi.mock('../storage', () => ({
  storage: {
    createAuditLog: vi.fn().mockResolvedValue(undefined),
    createProposal: vi.fn(),
    createVote: vi.fn(),
  },
}));

import {
  buildNormalizedAuthUser,
  generateTokens,
  getAuthenticatedUserId,
} from '../auth';
import {
  isSimulationAllowed,
  requireSimulationEnabled,
} from '../middleware/simulationQuarantine';
import dexRouter from '../routes/v1/yuki/dex';
import alertsRouter from '../routes/v1/yuki/alerts';
import executeRouter from '../routes/v1/yuki/execute';
import stakingRouter from '../routes/v1/yuki/staking';
import { kwetuService } from '../services/kwetuService';
import { pendingActionService } from '../services/pendingActionService';
import { KwetuCore } from '../core/kwetu';

describe('YUKI Phase 0 Execution-Authority Hardening', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NODE_ENV = 'test';
    delete process.env.FEATURE_ALLOW_SIMULATION;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  describe('Identity Normalization', () => {
    it('normalizes id, userId, claims.sub, roles, and daos consistently', () => {
      const normalized = buildNormalizedAuthUser({
        sub: 'user-123',
        email: 'user@example.com',
        roles: ['user', 'admin'],
        daos: ['dao-1'],
      });

      expect(normalized.id).toBe('user-123');
      expect(normalized.userId).toBe('user-123');
      expect(normalized.claims?.sub).toBe('user-123');
      expect(normalized.roles).toEqual(['user', 'admin']);
      expect(normalized.daos).toEqual(['dao-1']);
      expect(getAuthenticatedUserId({ user: normalized } as any)).toBe('user-123');
      expect(getAuthenticatedUserId({ user: { claims: { sub: 'legacy-1' } } } as any)).toBe('legacy-1');
    });
  });

  describe('Simulation Quarantine (501)', () => {
    it('returns 501 by default and even in production when FEATURE_ALLOW_SIMULATION=true', async () => {
      const app = express();
      app.get('/sim', requireSimulationEnabled('Test simulation'), (_req, res) => {
        res.json({ ok: true });
      });

      const res1 = await request(app).get('/sim');
      expect(res1.status).toBe(501);
      expect(res1.body.code).toBe('SIMULATION_QUARANTINED');

      process.env.NODE_ENV = 'production';
      process.env.FEATURE_ALLOW_SIMULATION = 'true';
      expect(isSimulationAllowed()).toBe(false);

      const res2 = await request(app).get('/sim');
      expect(res2.status).toBe(501);

      process.env.NODE_ENV = 'development';
      expect(isSimulationAllowed()).toBe(true);
      const res3 = await request(app).get('/sim');
      expect(res3.status).toBe(200);
      expect(res3.body.ok).toBe(true);
    });

    it('quarantines /v1/yuki/execute/move and /v1/yuki/staking/stake with 501', async () => {
      const { accessToken } = generateTokens({ sub: 'user-1', role: 'user' });
      const app = express();
      app.use(cookieParser());
      app.use(express.json());
      app.use('/execute', executeRouter);
      app.use('/staking', stakingRouter);

      const pRes = await request(app)
        .post('/execute/move')
        .set('Authorization', `Bearer ${accessToken}`)
        .set('Cookie', 'csrf_token=csrf-1')
        .set('x-csrf-token', 'csrf-1')
        .send({ fromAccount: 'a', toAccount: 'b', token: 'USDC', amount: '10' });
      expect(pRes.status).toBe(501);
      expect(pRes.body.code).toBe('SIMULATION_QUARANTINED');

      const rRes = await request(app)
        .post('/staking/stake')
        .set('Authorization', `Bearer ${accessToken}`)
        .set('Cookie', 'csrf_token=csrf-1')
        .set('x-csrf-token', 'csrf-1')
        .send({ amount: 10, lockPeriodDays: 30 });
      expect(rRes.status).toBe(501);
      expect(rRes.body.code).toBe('SIMULATION_QUARANTINED');
    });
  });

  describe('DEX Router Auth & Custodial Quarantine', () => {
    it('keeps public read-only discovery open while blocking unauthenticated/custodial swaps and cache clear', async () => {
      const app = express();
      app.use(cookieParser());
      app.use(express.json());
      app.use('/dex', dexRouter);

      const pubRes = await request(app).get('/dex/supported');
      expect(pubRes.status).toBe(200);

      const unauthSwap = await request(app)
        .post('/dex/swap/batch')
        .send({ swaps: [{ fromAsset: 'USDC', toAsset: 'CELO', amount: 10 }] });
      expect(unauthSwap.status).toBe(401);

      const { accessToken: userToken } = generateTokens({ sub: 'user-1', role: 'user' });
      const authBatch = await request(app)
        .post('/dex/swap/batch')
        .set('Authorization', `Bearer ${userToken}`)
        .set('Cookie', 'csrf_token=test-csrf')
        .set('x-csrf-token', 'test-csrf')
        .send({ swaps: [{ fromAsset: 'USDC', toAsset: 'CELO', amount: 10 }] });
      expect(authBatch.status).toBe(501);
      expect(authBatch.body.code).toBe('NON_CUSTODIAL_FLOW_REQUIRED');

      const userCacheDel = await request(app)
        .delete('/dex/cache')
        .set('Authorization', `Bearer ${userToken}`)
        .set('Cookie', 'csrf_token=test-csrf')
        .set('x-csrf-token', 'test-csrf');
      expect(userCacheDel.status).toBe(403);
    });
  });

  describe('Alerts Tenant Isolation', () => {
    it('prevents cross-tenant listing and deletion of alerts', async () => {
      const { accessToken: tokenA } = generateTokens({ sub: 'user-a', role: 'user' });
      const { accessToken: tokenB } = generateTokens({ sub: 'user-b', role: 'user' });

      const app = express();
      app.use(express.json());
      app.use('/alerts', alertsRouter);

      const createRes = await request(app)
        .post('/alerts')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ symbol: 'CELO', type: 'price_alert', message: 'Alert A' });
      expect(createRes.status).toBe(200);
      const alertId = createRes.body.data.id;

      const listB = await request(app)
        .get('/alerts')
        .set('Authorization', `Bearer ${tokenB}`);
      expect(listB.status).toBe(200);
      expect(listB.body.data).toEqual([]);

      const delB = await request(app)
        .delete(`/alerts/${alertId}`)
        .set('Authorization', `Bearer ${tokenB}`);
      expect(delB.status).toBe(404);
    });
  });

  describe('Agent Execution Severance', () => {
    it('blocks mismatched user execution and treasury withdrawal actions in kwetuService', async () => {
      (pendingActionService.consumePendingAction as any).mockResolvedValueOnce({
        token: 'tok-1',
        userId: 'user-owner',
        daoId: 'dao-1',
        actionType: 'create_proposal',
        payload: { title: 'Test' },
      });

      await expect(
        kwetuService.safeExecuteAction('tok-1', 'other-user')
      ).rejects.toThrow('Pending action does not belong to the authenticated user');

      (pendingActionService.consumePendingAction as any).mockResolvedValueOnce({
        token: 'tok-2',
        userId: 'user-owner',
        actionType: 'open_withdrawal',
        payload: { amount: 100 },
      });

      await expect(
        kwetuService.safeExecuteAction('tok-2', 'user-owner')
      ).rejects.toThrow('Direct agent-initiated treasury execution is disabled');
    });

    it('disables autonomous executeOperation in KwetuCore', async () => {
      const kwetu = new KwetuCore();
      const res = await kwetu.executeOperation({ steps: [] });
      expect(res.success).toBe(false);
      expect(res.code).toBe('AGENT_EXECUTION_DISABLED');
    });
  });
});
