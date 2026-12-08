import { ServiceType } from './types';
import type { OperationalFrameworkConfig } from './types';

function endpointFromUrl(
  rawUrl: string | undefined,
  fallbackHost: string,
  fallbackPort: number
): { host: string; port: number } {
  if (!rawUrl) return { host: fallbackHost, port: fallbackPort };

  try {
    const parsed = new URL(rawUrl);
    return {
      host: parsed.hostname,
      port: parsed.port ? Number(parsed.port) : fallbackPort,
    };
  } catch {
    return { host: fallbackHost, port: fallbackPort };
  }
}

function positivePort(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 65535 ? parsed : fallback;
}

export function getOperationalServiceEndpoints(): OperationalFrameworkConfig['discovery']['expectedServices'] {
  const database = endpointFromUrl(
    process.env.DATABASE_URL,
    process.env.DB_HOST || 'localhost',
    positivePort(process.env.DB_PORT, 5432)
  );
  const redis = endpointFromUrl(
    process.env.REDIS_URL,
    process.env.REDIS_HOST || 'localhost',
    positivePort(process.env.REDIS_PORT, 6379)
  );

  return [
    {
      name: 'API Server',
      type: ServiceType.API_SERVER,
      host: process.env.API_HOST || 'localhost',
      port: positivePort(process.env.PORT, 5000),
      protocol: 'http',
    },
    { name: 'PostgreSQL', type: ServiceType.DATABASE, ...database, protocol: 'tcp' },
    { name: 'Redis', type: ServiceType.CACHE, ...redis, protocol: 'tcp' },
  ];
}
