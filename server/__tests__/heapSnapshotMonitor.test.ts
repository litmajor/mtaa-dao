import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HeapUsageSummary } from '../utils/memoryUsage';
import { HeapSnapshotMonitor } from '../utils/heapSnapshotMonitor';

const originalEnv = {
  enabled: process.env.HEAP_SNAPSHOT_ENABLED,
  threshold: process.env.HEAP_SNAPSHOT_THRESHOLD_PERCENT,
  cooldown: process.env.HEAP_SNAPSHOT_COOLDOWN_MS,
  directory: process.env.HEAP_SNAPSHOT_DIR,
};
let temporaryDirectory: string | null = null;

afterEach(() => {
  vi.restoreAllMocks();
  if (temporaryDirectory) {
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
    temporaryDirectory = null;
  }
  for (const [key, value] of Object.entries({
    HEAP_SNAPSHOT_ENABLED: originalEnv.enabled,
    HEAP_SNAPSHOT_THRESHOLD_PERCENT: originalEnv.threshold,
    HEAP_SNAPSHOT_COOLDOWN_MS: originalEnv.cooldown,
    HEAP_SNAPSHOT_DIR: originalEnv.directory,
  })) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('HeapSnapshotMonitor', () => {
  it('captures only opted-in high-water snapshots after the configured threshold', () => {
    temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'mtaa-heap-monitor-'));
    process.env.HEAP_SNAPSHOT_ENABLED = 'true';
    process.env.HEAP_SNAPSHOT_THRESHOLD_PERCENT = '85';
    process.env.HEAP_SNAPSHOT_COOLDOWN_MS = '3600000';
    process.env.HEAP_SNAPSHOT_DIR = temporaryDirectory;
    const snapshotWriter = vi.fn((fileName: string) => fileName);
    const monitor = new HeapSnapshotMonitor(snapshotWriter);
    const summary: HeapUsageSummary = {
      usedMB: 850,
      allocatedMB: 900,
      limitMB: 1000,
      usagePercent: 85,
      allocatedPercent: 90,
    };

    monitor.captureIfNeeded({ ...summary, usagePercent: 84 });
    expect(snapshotWriter).not.toHaveBeenCalled();

    monitor.captureIfNeeded(summary);
    monitor.captureIfNeeded(summary);

    expect(snapshotWriter).toHaveBeenCalledTimes(1);
    expect(snapshotWriter.mock.calls[0]?.[0]).toContain(temporaryDirectory);
  });

  it('does not capture snapshots unless explicitly enabled', () => {
    process.env.HEAP_SNAPSHOT_ENABLED = 'false';
    const snapshotWriter = vi.fn((fileName: string) => fileName);
    const monitor = new HeapSnapshotMonitor(snapshotWriter);

    monitor.captureIfNeeded({
      usedMB: 900,
      allocatedMB: 950,
      limitMB: 1000,
      usagePercent: 90,
      allocatedPercent: 95,
    });

    expect(snapshotWriter).not.toHaveBeenCalled();
  });
});
