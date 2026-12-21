import cron, { type ScheduledTask, type TaskContext, type TaskFn, type TaskOptions } from 'node-cron';
import { metricsCollector } from '../monitoring/metricsCollector';
import { logger } from './logger';
import { JobExecutionRegistry } from './jobExecutionGuard';

function durationFrom(context: TaskContext): number {
  const startedAt = context.execution?.startedAt?.getTime();
  const finishedAt = context.execution?.finishedAt?.getTime();
  return startedAt !== undefined && finishedAt !== undefined
    ? Math.max(0, finishedAt - startedAt)
    : 0;
}

export function scheduleMonitoredCronJob(
  name: string,
  expression: string,
  callback: TaskFn,
  options: TaskOptions = {}
): ScheduledTask {
  JobExecutionRegistry.registerJob(name);

  const task = cron.schedule(expression, callback, {
    ...options,
    name,
    noOverlap: options.noOverlap ?? true,
    suppressMissedWarning: true,
  });

  task.on('execution:started', (context) => {
    JobExecutionRegistry.markStart(name);
    metricsCollector.recordCronJobEvent(name, 'started');
    logger.debug(`[CRON] ${name} started`, {
      scheduledAt: context.date.toISOString(),
      triggeredAt: context.triggeredAt.toISOString(),
    });
  });

  task.on('execution:finished', (context) => {
    const duration = durationFrom(context);
    JobExecutionRegistry.markEnd(name);
    metricsCollector.recordCronJobEvent(name, 'completed', duration);
    logger.debug(`[CRON] ${name} completed`, { durationMs: duration });
  });

  task.on('execution:failed', (context) => {
    const duration = durationFrom(context);
    const error = context.execution?.error ?? new Error(`Scheduled job ${name} failed`);
    JobExecutionRegistry.markEnd(name, error);
    metricsCollector.recordCronJobEvent(name, 'failed', duration);
    logger.error(`[CRON] ${name} failed`, error, { durationMs: duration });
  });

  const recordSkipped = (
    event: 'missed' | 'overlap' | 'skipped',
    context: TaskContext
  ) => {
    JobExecutionRegistry.markSkipped(name);
    metricsCollector.recordCronJobEvent(name, event);
    logger.warn(`[CRON] ${name} ${event}`, {
      scheduledAt: context.date.toISOString(),
      triggeredAt: context.triggeredAt.toISOString(),
      reason: context.reason,
    });
  };

  task.on('execution:missed', (context) => recordSkipped('missed', context));
  task.on('execution:overlap', (context) => recordSkipped('overlap', context));
  task.on('execution:skipped', (context) => recordSkipped('skipped', context));
  task.on('execution:maxReached', (context) => {
    metricsCollector.recordCronJobEvent(name, 'max_reached');
    logger.warn(`[CRON] ${name} reached its maximum execution count`, {
      scheduledAt: context.date.toISOString(),
    });
  });

  return task;
}
