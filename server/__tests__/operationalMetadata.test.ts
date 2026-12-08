import { afterEach, describe, expect, it } from 'vitest';
import { createServiceId } from '../services/operational/discovery/discovery';
import { getOperationalServiceEndpoints } from '../services/operational/serviceEndpoints';
import { ServiceType } from '../services/operational/types';
import { getSingletonHealthStatus, logSingletonCreation, singletonVerifier } from '../utils/singletonVerifier';
import { singletonRegistry } from '../utils/singletonRegistry';

const originalEnv = {
  databaseUrl: process.env.DATABASE_URL,
  redisUrl: process.env.REDIS_URL,
  port: process.env.PORT,
};

afterEach(() => {
  singletonVerifier.reset();
  for (const [key, value] of Object.entries({
    DATABASE_URL: originalEnv.databaseUrl,
    REDIS_URL: originalEnv.redisUrl,
    PORT: originalEnv.port,
  })) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('operational metadata', () => {
  it('uses stable service identities across repeated discovery snapshots', () => {
    const service = {
      name: 'PostgreSQL',
      type: ServiceType.DATABASE,
      host: 'db.internal',
      port: 5432,
    };

    expect(createServiceId(service)).toBe(createServiceId({ ...service, name: ' postgresql ' }));
    expect(createServiceId(service)).not.toBe(createServiceId({ ...service, port: 5433 }));
  });

  it('derives expected endpoints from connection URLs without retaining credentials', () => {
    process.env.DATABASE_URL = 'postgresql://db-user:db-password@db.internal:6543/mtaa';
    process.env.REDIS_URL = 'redis://cache-user:cache-password@redis.internal:6380/0';
    process.env.PORT = '4321';

    const services = getOperationalServiceEndpoints();
    const database = services.find((service) => service.type === ServiceType.DATABASE);
    const cache = services.find((service) => service.type === ServiceType.CACHE);
    const api = services.find((service) => service.type === ServiceType.API_SERVER);

    expect(database).toMatchObject({ host: 'db.internal', port: 6543 });
    expect(cache).toMatchObject({ host: 'redis.internal', port: 6380 });
    expect(api).toMatchObject({ port: 4321 });
    expect(JSON.stringify(services)).not.toContain('db-password');
    expect(JSON.stringify(services)).not.toContain('cache-password');
  });

  it('reports repeated registered singleton construction', () => {
    logSingletonCreation('test-singleton');
    logSingletonCreation('test-singleton');

    expect(getSingletonHealthStatus()).toMatchObject({
      allValid: false,
      totalServices: 1,
      instances: [{ serviceName: 'test-singleton', count: 2 }],
    });
  });

  it('returns the same instance for a registered singleton name', () => {
    let factoryCalls = 0;
    const name = `test-registry-${Date.now()}`;
    const first = singletonRegistry.get(name, () => {
      factoryCalls++;
      return { id: 'shared' };
    });
    const second = singletonRegistry.get(name, () => {
      factoryCalls++;
      return { id: 'duplicate' };
    });

    expect(second).toBe(first);
    expect(factoryCalls).toBe(1);
  });
});
