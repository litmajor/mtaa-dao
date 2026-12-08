import fs from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';
import { getHeapUsageSummary } from './memoryUsage';
import type { HeapUsageSummary } from './memoryUsage';
import { logger } from './logger';

function getPercentSetting(name: string, fallback: number): number {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) && parsed >= 1 && parsed <= 100 ? parsed : fallback;
}

function getPositiveIntegerSetting(name: string, fallback: number): number {
  const parsed = Number(process.env[name]);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export class HeapSnapshotMonitor {
  private readonly enabled: boolean;
  private readonly thresholdPercent: number;
  private readonly cooldownMs: number;
  private readonly maxFiles: number;
  private highestCapturedPercent = 0;
  private lastAttemptAt = 0;

  constructor(
    private readonly writeSnapshot: (fileName: string) => string = v8.writeHeapSnapshot,
    private readonly getHeapSummary: () => HeapUsageSummary = getHeapUsageSummary,
  ) {
    this.enabled = process.env.HEAP_SNAPSHOT_ENABLED === 'true';
    this.thresholdPercent = getPercentSetting('HEAP_SNAPSHOT_THRESHOLD_PERCENT', 85);
    this.cooldownMs = getPositiveIntegerSetting('HEAP_SNAPSHOT_COOLDOWN_MS', 60 * 60 * 1000);
    this.maxFiles = getPositiveIntegerSetting('HEAP_SNAPSHOT_MAX_FILES', 2);
  }

  captureIfNeeded(heap: HeapUsageSummary = this.getHeapSummary()): void {
    if (!this.enabled) return;

    const now = Date.now();
    if (
      heap.usagePercent < this.thresholdPercent ||
      heap.usagePercent <= this.highestCapturedPercent ||
      now - this.lastAttemptAt < this.cooldownMs
    ) {
      return;
    }

    this.lastAttemptAt = now;
    const directory = path.resolve(
      process.env.HEAP_SNAPSHOT_DIR || path.join(process.cwd(), 'server', 'logs', 'heap-snapshots')
    );
    const timestamp = new Date(now).toISOString().replace(/[:.]/g, '-');
    const fileName = path.join(directory, `heap-${process.pid}-${timestamp}.heapsnapshot`);

    try {
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      if (process.platform !== 'win32') {
        fs.chmodSync(directory, 0o700);
      }

      const snapshotPath = this.writeSnapshot(fileName);
      this.highestCapturedPercent = heap.usagePercent;
      this.pruneOldSnapshots(directory);
      logger.warn('Captured opt-in high-water heap snapshot', {
        snapshotPath,
        heapUsedMB: heap.usedMB,
        heapLimitMB: heap.limitMB,
        heapUsagePercent: heap.usagePercent,
      });
    } catch (error) {
      logger.error('Failed to capture opt-in high-water heap snapshot', error, {
        heapUsedMB: heap.usedMB,
        heapLimitMB: heap.limitMB,
        heapUsagePercent: heap.usagePercent,
      });
    }
  }

  private pruneOldSnapshots(directory: string): void {
    try {
      const snapshots = fs.readdirSync(directory)
        .filter((name) => /^heap-\d+-.*\.heapsnapshot$/.test(name))
        .map((name) => {
          const filePath = path.join(directory, name);
          return { filePath, modifiedAt: fs.statSync(filePath).mtimeMs };
        })
        .sort((left, right) => left.modifiedAt - right.modifiedAt);

      for (const snapshot of snapshots.slice(0, Math.max(0, snapshots.length - this.maxFiles))) {
        fs.unlinkSync(snapshot.filePath);
        logger.info('Removed old heap snapshot after retention limit', {
          snapshotPath: snapshot.filePath,
          maxFiles: this.maxFiles,
        });
      }
    } catch (error) {
      logger.error('Failed to enforce heap snapshot retention limit', error, {
        directory,
        maxFiles: this.maxFiles,
      });
    }
  }
}

export const heapSnapshotMonitor = new HeapSnapshotMonitor();
