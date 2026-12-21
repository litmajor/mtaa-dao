import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ServiceHealthStatus, ServiceType } from '../types';
import type { OperationalFrameworkConfig } from '../types';
import type { MappedRoute } from '../../../middleware/dynamic-route-mapper';
import { SystemDiscovery } from './discovery';

const config: OperationalFrameworkConfig = {
  discovery: {
    enabled: true,
    intervalMs: 30000,
    healthCheckTimeout: 5000,
    retryAttempts: 0,
    expectedServices: [
      {
        name: 'API Server',
        type: ServiceType.API_SERVER,
        host: '127.0.0.1',
        port: 5000,
        protocol: 'http',
      },
    ],
  },
  audit: {
    enabled: false,
    storageBackend: 'file',
    immutabilityEnabled: false,
    hashChainVerification: false,
  },
  vault: {
    enabled: false,
    rotationEnabled: false,
    rotationIntervalDays: 7,
    driftDetectionEnabled: false,
  },
  validation: {
    enabled: false,
    intervalMs: 300000,
    criticalityThreshold: 'low',
  },
  remediation: {
    enabled: false,
    requiresApprovalForDestructive: true,
    maxAttemptsPerService24h: 3,
    autoRemediateNonDestructive: false,
  },
};

describe('SystemDiscovery startup', () => {
  let discovery: SystemDiscovery | undefined;

  afterEach(async () => {
    await discovery?.stop();
    discovery = undefined;
    vi.restoreAllMocks();
  });

  it('starts monitoring without waiting for initial health probes', async () => {
    vi.spyOn(axios, 'get').mockImplementation(() => new Promise(() => undefined));
    discovery = new SystemDiscovery(config);

    let timeout: ReturnType<typeof setTimeout> | undefined;
    const startupCompleted = await Promise.race([
      discovery.start({ waitForInitialDiscovery: false }).then(() => true),
      new Promise<boolean>((resolve) => {
        timeout = setTimeout(() => resolve(false), 500);
      }),
    ]);
    if (timeout) clearTimeout(timeout);

    expect(startupCompleted).toBe(true);
    expect(discovery.isDiscoveryRunning()).toBe(true);
    expect(axios.get).toHaveBeenCalledOnce();
  });

  it('registers API route groups and reflects their observed runtime status', async () => {
    discovery = new SystemDiscovery(config);
    const createRoute = (path: string): MappedRoute => ({
      method: 'GET',
      path,
      handler: 'testHandler',
      middleware: [],
      tags: [],
      riskLevel: 'low',
      accessLog: { totalRequests: 0 },
      protected: false,
      description: `GET ${path}`,
      owner: 'core',
    });
    const marketRoute = createRoute('/api/v1/yuki/market/markets');
    const routes = [
      marketRoute,
      createRoute('/api/v1/yuki/bridge/chains'),
      createRoute('/api/v1/dashboard/okedi'),
      createRoute('/api/v1/dashboard/amara'),
      createRoute('/api/dashboard/portfolio'),
    ];

    discovery.registerApplicationRoutes(routes);
    const services = discovery.getServicesByType(ServiceType.APPLICATION_COMPONENT);
    const service = services.find((candidate) => candidate.name === 'Yuki Market Application Service');

    expect(services.map((candidate) => candidate.name).sort()).toEqual([
      'Amara Dashboard Application Service',
      'Amara Portfolio Application Service',
      'Okedi Dashboard Application Service',
      'Yuki Bridge Application Service',
      'Yuki Market Application Service',
    ]);
    expect(service).toBeDefined();
    if (!service) throw new Error('Yuki market application service was not registered');
    expect(service.metadata).toMatchObject({
      registrationState: 'registered',
      domain: 'yuki/market',
      routePrefix: '/api/v1/yuki/market',
      routeCount: 1,
      methods: ['GET'],
    });
    expect(services.find((candidate) => candidate.name === 'Okedi Dashboard Application Service')?.metadata)
      .toMatchObject({ domain: 'okedi/dashboard', routePrefix: '/api/v1/dashboard/okedi' });
    expect(services.find((candidate) => candidate.name === 'Amara Portfolio Application Service')?.metadata)
      .toMatchObject({ domain: 'amara/portfolio', routePrefix: '/api/dashboard/portfolio' });

    await discovery.checkServiceHealth(service);
    expect(service.healthStatus).toBe(ServiceHealthStatus.UNKNOWN);

    marketRoute.accessLog.lastAccessed = new Date();
    marketRoute.accessLog.totalRequests = 1;
    marketRoute.accessLog.lastStatusCode = 503;
    marketRoute.accessLog.lastError = 'HTTP 503';
    await discovery.checkServiceHealth(service);
    expect(service.healthStatus).toBe(ServiceHealthStatus.DEGRADED);

    marketRoute.accessLog.lastAccessed = new Date(Date.now() + 1);
    marketRoute.accessLog.lastStatusCode = 200;
    delete marketRoute.accessLog.lastError;
    await discovery.checkServiceHealth(service);
    expect(service.healthStatus).toBe(ServiceHealthStatus.HEALTHY);
    expect(service.metadata?.requestCount).toBe(1);
  });
});
