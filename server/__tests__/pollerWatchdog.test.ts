import { afterEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '../utils/logger';
import { startPollerWatchdog } from '../utils/pollerWatchdog';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('startPollerWatchdog', () => {
  it('logs the poller name and context when its deadline expires', async () => {
    const logger = new Logger('test');
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const stop = startPollerWatchdog(logger, 'transaction-monitor', 5, { tickId: 'tick-1' });

    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(error).toHaveBeenCalledWith(
      'Poller tick exceeded its deadline; the operation remains active',
      undefined,
      { poller: 'transaction-monitor', timeoutMs: 5, tickId: 'tick-1' }
    );
    stop();
  });

  it('clears the deadline when the operation settles in time', async () => {
    const logger = new Logger('test');
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const stop = startPollerWatchdog(logger, 'contribution-indexer', 5);

    stop();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(error).not.toHaveBeenCalled();
  });
});
