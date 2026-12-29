import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockGetAmaraPortfolioView,
  mockLoadUserGraph,
  mockGetAmaraVaultsAndPools,
  mockGetAmaraForecastAndPlan,
  mockGetDashboardPersonaHandler,
} = vi.hoisted(() => ({
  mockGetAmaraPortfolioView: vi.fn(),
  mockLoadUserGraph: vi.fn(),
  mockGetAmaraVaultsAndPools: vi.fn(),
  mockGetAmaraForecastAndPlan: vi.fn(),
  mockGetDashboardPersonaHandler: vi.fn((req, res) => {
    res.json({ persona: req.params.persona, source: 'persona-dispatcher' });
  }),
}));

vi.mock('../auth', () => ({
  isAuthenticated: (req: any, _res: any, next: any) => {
    req.user = { id: 'user-1', role: 'user' };
    next();
  },
}));

vi.mock('../services/assetGraphService', () => ({
  assetGraphService: {
    getAmaraPortfolioView: mockGetAmaraPortfolioView,
    loadUserGraph: mockLoadUserGraph,
    getNetExposure: vi.fn(),
  },
}));

vi.mock('../services/amaraForecastService', () => ({
  getAmaraVaultsAndPools: mockGetAmaraVaultsAndPools,
  getAmaraForecastAndPlan: mockGetAmaraForecastAndPlan,
}));

vi.mock('../utils/logger', () => ({
  Logger: {
    getLogger: () => ({
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    }),
  },
}));

import amaraRoutes from '../routes/amara';

describe('Experience Phase 5 — Amara server route collision regression', () => {
  let app: express.Express;

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetAmaraPortfolioView.mockResolvedValue({ sections: { overview: { totalValueUSD: 1500 } } });
    mockLoadUserGraph.mockResolvedValue({
      nodes: new Map(),
      byProtocol: new Map(),
      compositeExposures: new Map(),
      liquidationRisks: [],
      portfolioMetrics: {
        totalValueUSD: 1500,
        totalYieldUSD: 120,
        totalYieldAPY: 8,
        riskScore: 25,
        protocolExposureCount: 1,
        uniqueAssets: 2,
        lastSyncedAt: Date.now(),
      },
    });
    mockGetAmaraVaultsAndPools.mockResolvedValue({ maonoVaults: [], investmentPools: [] });
    mockGetAmaraForecastAndPlan.mockResolvedValue({
      currentNavUsd: 1500,
      weightedApyPct: 8,
      riskProfile: 'balanced',
      monthlyContributionUsd: 250,
      horizons: [],
      series: [],
      drawdownScenarios: [],
      allocationPlan: [],
    });

    app = express();
    app.use(express.json());
    // Mirrors server/routes.ts registration BEFORE server/index.ts amaraRoutes mount
    app.get('/api/dashboard/:persona(okedi|yuki|amara)', mockGetDashboardPersonaHandler);
    app.use('/api/dashboard', amaraRoutes);
  });

  it('routes Amara portfolio, exposures, risks, yields, and forecast to amaraRoutes handlers', async () => {
    const portfolioRes = await request(app).get('/api/dashboard/portfolio');
    expect(portfolioRes.status).toBe(200);
    expect(portfolioRes.body.success).toBe(true);
    expect(mockGetAmaraPortfolioView).toHaveBeenCalledWith('user-1');

    const exposuresRes = await request(app).get('/api/dashboard/exposures');
    expect(exposuresRes.status).toBe(200);
    expect(exposuresRes.body.success).toBe(true);
    expect(Array.isArray(exposuresRes.body.exposures)).toBe(true);

    const risksRes = await request(app).get('/api/dashboard/risks');
    expect(risksRes.status).toBe(200);
    expect(risksRes.body.success).toBe(true);
    expect(risksRes.body.summary.riskScore).toBe(25);

    const yieldsRes = await request(app).get('/api/dashboard/yields');
    expect(yieldsRes.status).toBe(200);
    expect(yieldsRes.body.success).toBe(true);
    expect(yieldsRes.body.yields).toBeDefined();

    const forecastRes = await request(app).get('/api/dashboard/forecast?riskProfile=balanced&monthlyContributionUsd=250');
    expect(forecastRes.status).toBe(200);
    expect(forecastRes.body.success).toBe(true);
    expect(mockGetAmaraForecastAndPlan).toHaveBeenCalledWith('user-1', {
      riskProfile: 'balanced',
      monthlyContributionUsd: 250,
    });
  });

  it('keeps generic /api/dashboard/:persona routes functional for okedi, yuki, and amara', async () => {
    for (const persona of ['okedi', 'yuki', 'amara']) {
      const res = await request(app).get(`/api/dashboard/${persona}`);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ persona, source: 'persona-dispatcher' });
    }
    expect(mockGetDashboardPersonaHandler).toHaveBeenCalledTimes(3);
  });
});
