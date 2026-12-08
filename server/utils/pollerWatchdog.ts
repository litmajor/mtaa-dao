import type { Logger } from './logger';

export function startPollerWatchdog(
  logger: Logger,
  poller: string,
  timeoutMs: number,
  context: Record<string, unknown> = {}
): () => void {
  const timer = setTimeout(() => {
    logger.error('Poller tick exceeded its deadline; the operation remains active', undefined, {
      poller,
      timeoutMs,
      ...context,
    });
  }, timeoutMs);

  timer.unref?.();
  return () => clearTimeout(timer);
}
