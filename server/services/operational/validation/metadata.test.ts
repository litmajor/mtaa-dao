import { describe, expect, it } from 'vitest';
import type { ArchitectureValidationReport } from '../types';
import { architectureReportFingerprint } from './metadata';

function createReport(): ArchitectureValidationReport {
  return {
    id: 'report-one',
    generatedAt: new Date('2026-01-01T00:00:00.000Z'),
    systemMetadata: {
      id: 'metadata-one',
      version: '1',
      capturedAt: new Date('2026-01-01T00:00:00.000Z'),
      services: [],
      dependencies: [],
      privilegeMatrix: {},
      expectedServices: [],
      missingServices: [],
      unexpectedServices: [],
      topologyHash: 'topology',
    },
    gaps: [],
    healthStatus: 'healthy',
    totalServices: 0,
    healthyServices: 0,
    degradedServices: 0,
    offlineServices: 0,
    totalDependencies: 0,
    brokenDependencies: 0,
    circularDependencies: [],
    recommendations: [],
  };
}

describe('architecture validation report fingerprint', () => {
  it('ignores report IDs and timestamps when no architecture state changed', () => {
    const first = createReport();
    const next = createReport();
    first.gaps.push({
      id: 'gap-one',
      detectedAt: new Date('2026-01-01T00:00:00.000Z'),
      category: 'unhealthy_service',
      severity: 'warning',
      affectedServices: ['service-one'],
      description: 'Service is offline',
      impact: 'Requests cannot be served',
      suggestedRemediation: 'Restore the service',
      resolved: false,
    });
    next.gaps.push({
      ...first.gaps[0],
      id: 'gap-two',
      detectedAt: new Date('2026-01-01T00:05:00.000Z'),
    });
    next.id = 'report-two';
    next.generatedAt = new Date('2026-01-01T00:05:00.000Z');
    next.systemMetadata.id = 'metadata-two';
    next.systemMetadata.capturedAt = new Date('2026-01-01T00:05:00.000Z');
    next.systemMetadata.version = '2026-01-01T00:05:00.000Z';

    expect(architectureReportFingerprint(next)).toBe(architectureReportFingerprint(first));
  });

  it('changes when architecture health changes', () => {
    const healthy = createReport();
    const degraded = createReport();
    degraded.healthStatus = 'degraded';

    expect(architectureReportFingerprint(degraded)).not.toBe(
      architectureReportFingerprint(healthy)
    );
  });
});
