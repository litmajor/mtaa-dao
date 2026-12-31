import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
// @ts-ignore
import request from 'supertest';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
}));

vi.mock('../../../middleware/auth', () => ({
  authenticateToken: (req: { user?: { id: string } }, _res: unknown, next: () => void) => {
    req.user = { id: 'user-1' };
    next();
  },
}));
vi.mock('../../../utils/logger', () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../../db', () => ({ pool: { query: mocks.query } }));

import watchlistRouter from './watchlist';

const app = express();
app.use(express.json());
app.use('/api/v1/yuki/watchlist', watchlistRouter);

describe('POST /api/v1/yuki/watchlist/:watchlistId/items', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('resolves an asset ticker to a symbol record before adding it', async () => {
    mocks.query
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'list-1' }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'symbol-1', ticker: 'BTC' }] })
      .mockResolvedValueOnce({
        rowCount: 1,
        rows: [{ id: 'item-1', watchlist_id: 'list-1', item_type: 'symbol', symbol_id: 'symbol-1' }],
      });

    const response = await request(app)
      .post('/api/v1/yuki/watchlist/list-1/items')
      .send({ itemType: 'symbol', targetId: 'btc', metadata: { preferredPair: 'BTC/USDT' } })
      .timeout({ response: 5000, deadline: 10000 });

    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({
      id: 'item-1',
      symbol_id: 'symbol-1',
      target_name: 'BTC',
    });
    expect(mocks.query.mock.calls[1][0]).toContain('INSERT INTO symbols');
    expect(mocks.query.mock.calls[1][1]).toEqual(['BTC']);
    expect(mocks.query.mock.calls[2][1]).toEqual([
      'list-1',
      'symbol',
      'symbol-1',
      null,
      null,
      null,
      { preferredPair: 'BTC/USDT' },
    ]);
  });
});
