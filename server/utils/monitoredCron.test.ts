import { afterEach, describe, expect, it } from 'vitest';
import { metricsCollector } from '../monitoring/metricsCollector';
import { JobExecutionRegistry } from './jobExecutionGuard';
import { scheduleMonitoredCronJob } from './monitoredCron';

describe('monitored cron jobs', () => {
  let task: ReturnType<typeof scheduleMonitoredCronJob> | undefined;

  afterEach(async () => {
    await task?.destroy();
    task = undefined;
  });

  it('records the outcome of a manually invoked job', async () => {
    const name = `cron-test-${Date.now()}`;
    task = scheduleMonitoredCronJob(name, '0 0 * * *', async () => undefined);

    await task.execute();

    const stats = JobExecutionRegistry.getStats(name);
    expect(stats?.executionCount).toBe(1);
    expect(stats?.isRunning).toBe(false);
    expect(metricsCollector.getPrometheusMetrics()).toContain(
      `scheduled_job_events_total{job="${name}",outcome="completed"} 1`
    );
    expect(task.isBusy()).toBe(false);
  });

  it('records job failures and clears the running state', async () => {
    const name = `cron-failure-test-${Date.now()}`;
    task = scheduleMonitoredCronJob(name, '0 0 * * *', async () => {
      throw new Error('expected failure');
    });

    await expect(task.execute()).rejects.toThrow('expected failure');

    const stats = JobExecutionRegistry.getStats(name);
    expect(stats?.executionCount).toBe(1);
    expect(stats?.errorCount).toBe(1);
    expect(stats?.isRunning).toBe(false);
    expect(metricsCollector.getPrometheusMetrics()).toContain(
      `scheduled_job_events_total{job="${name}",outcome="failed"} 1`
    );
  });
});
