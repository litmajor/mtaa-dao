import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockPoolQuery,
  mockSendTelegramMessage,
  mockGetOHLCVFromExchange,
  mockGetCandles,
  mockSearchPairs,
  mockGetBalancesForCredential,
  mockFetchOpenPositionsForCredential,
  mockPlaceMarketOrderForCredential,
  mockGetPositionById,
  mockClosePosition,
} = vi.hoisted(() => ({
  mockPoolQuery: vi.fn(),
  mockSendTelegramMessage: vi.fn(),
  mockGetOHLCVFromExchange: vi.fn(),
  mockGetCandles: vi.fn(),
  mockSearchPairs: vi.fn(),
  mockGetBalancesForCredential: vi.fn(),
  mockFetchOpenPositionsForCredential: vi.fn(),
  mockPlaceMarketOrderForCredential: vi.fn(),
  mockGetPositionById: vi.fn(),
  mockClosePosition: vi.fn(),
}));

vi.mock('../db', () => ({
  db: { select: vi.fn(), insert: vi.fn(), transaction: vi.fn() },
  pool: { query: mockPoolQuery },
}));

vi.mock('../storage', () => ({
  db: { select: vi.fn(), insert: vi.fn(), transaction: vi.fn() },
  storage: { createAuditLog: vi.fn() },
}));

vi.mock('../utils/logger', () => {
  const logObj = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  class MockLogger {
    info = logObj.info;
    warn = logObj.warn;
    error = logObj.error;
    debug = logObj.debug;
    static getLogger() {
      return logObj;
    }
  }
  return { logger: logObj, Logger: MockLogger };
});

vi.mock('../services/tokenBlacklist', () => ({
  isTokenBlacklisted: vi.fn().mockResolvedValue(false),
  areUserTokensRevoked: vi.fn().mockResolvedValue(false),
}));

vi.mock('../middleware/advancedModeGuard', () => ({
  default: (_req: any, _res: any, next: any) => next(),
  advancedModeGuard: (_req: any, _res: any, next: any) => next(),
}));

vi.mock('../services/telegram', () => ({
  sendTelegramMessage: mockSendTelegramMessage,
}));

vi.mock('../services/ohlcvServicev1', () => ({
  ohlcvService: { getCandles: mockGetCandles },
}));

vi.mock('../services/dexscreenerClient', () => ({
  dexscreenerClient: { searchPairs: mockSearchPairs },
}));

vi.mock('../services/ccxtService', () => {
  const svc = {
    getOHLCVFromExchange: mockGetOHLCVFromExchange,
    getBalancesForCredential: mockGetBalancesForCredential,
    fetchOpenPositionsForCredential: mockFetchOpenPositionsForCredential,
    placeMarketOrderForCredential: mockPlaceMarketOrderForCredential,
    getAvailableExchanges: vi.fn().mockReturnValue(['binance', 'kraken']),
    clearCaches: vi.fn(),
    getCacheStats: vi.fn().mockReturnValue({}),
  };
  return { default: svc, ccxtService: svc };
});

vi.mock('../repositories/futuresPositionRepository', () => ({
  futuresPositionRepository: {
    getPositionById: mockGetPositionById,
    closePosition: mockClosePosition,
  },
}));

vi.mock('../services/priceOracle', () => ({
  priceOracle: {
    getValuationPrices: vi.fn().mockResolvedValue(new Map([['CELO', { priceUsd: 2 }]])),
    getPrice: vi.fn().mockResolvedValue({ priceUsd: 2 }),
  },
}));

import { generateTokens } from '../auth';
import telegramRouter from '../routes/v1/yuki/telegram';
import analyticsRouter from '../routes/v1/yuki/analytics';
import strategiesRouter from '../routes/v1/yuki/strategies';
import { yukiTelegramService } from '../services/yukiTelegramService';

describe('YUKI Telegram, Multi-Chain OHLCV & Dataset Export', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPoolQuery.mockReset();
    delete process.env.TELEGRAM_WEBHOOK_SECRET;
  });

  it('generates one-time Telegram link code, enforces webhook secret, and executes /link, /kill, and /close confirm', async () => {
    const { accessToken } = generateTokens({ sub: 'user-1', role: 'user' });
    const app = express();
    app.use(cookieParser());
    app.use(express.json());
    app.use('/telegram', telegramRouter);

    // 1) Generate link code
    mockPoolQuery
      .mockResolvedValueOnce({ rows: [] }) // DDL table
      .mockResolvedValueOnce({ rows: [] }) // DDL index
      .mockResolvedValueOnce({ rows: [] }); // insert token

    const codeRes = await request(app)
      .post('/telegram/link-code')
      .set('Authorization', `Bearer ${accessToken}`)
      .set('Cookie', 'csrf_token=csrf-1')
      .set('x-csrf-token', 'csrf-1');

    expect(codeRes.status).toBe(200);
    expect(codeRes.body.data.code).toHaveLength(10);
    expect(codeRes.body.data.botCommand).toMatch(/^\/link /);

    // 2) Webhook secret check
    process.env.TELEGRAM_WEBHOOK_SECRET = 'sec-123';
    const badSec = await request(app)
      .post('/telegram/webhook')
      .send({ message: { chat: { id: 999 }, text: '/portfolio' } });
    expect(badSec.status).toBe(401);

    // 3) /link consumption
    mockPoolQuery
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ user_id: 'user-1' }] }) // consume code
      .mockResolvedValueOnce({ rows: [] }); // update users.telegram_chat_id

    const linkRes = await yukiTelegramService.handleWebhookUpdate({
      message: { chat: { id: 999 }, text: `/link ${codeRes.body.data.code}` },
    });
    expect(linkRes.handled).toBe(true);
    expect(mockSendTelegramMessage).toHaveBeenCalledWith('999', expect.stringContaining('YUKI Telegram Linked'));

    // 4) /kill activates kill switch in DB
    mockPoolQuery
      .mockResolvedValueOnce({ rows: [{ id: 'user-1' }] }) // findUserByChatId
      .mockResolvedValueOnce({ rows: [] }) // ensureRiskSettingsTable
      .mockResolvedValueOnce({ rows: [] }) // getRiskSettings
      .mockResolvedValueOnce({ rows: [{ user_id: 'user-1', kill_switch_active: true }] }); // upsert

    const killRes = await yukiTelegramService.handleWebhookUpdate({
      message: { chat: { id: 999 }, text: '/kill' },
    });
    expect(killRes.reply).toContain('EMERGENCY KILL SWITCH ACTIVATED');

    // 5) /close <posId> confirm closes tracked futures position
    mockPoolQuery.mockResolvedValueOnce({ rows: [{ id: 'user-1' }] });
    mockGetPositionById.mockResolvedValueOnce({
      id: 'pos-1',
      credential_id: 'cred-1',
      symbol: 'CELO/USDT:USDT',
      side: 'long',
      contracts: 10,
      entry_price: 2,
      closed_at: undefined,
    });
    mockPlaceMarketOrderForCredential.mockResolvedValueOnce({ average: 2.5, fee: 0.5 });

    const closeRes = await yukiTelegramService.handleWebhookUpdate({
      message: { chat: { id: 999 }, text: '/close pos-1 confirm' },
    });
    expect(closeRes.reply).toContain('Realized PnL: $4.50');
    expect(mockClosePosition).toHaveBeenCalledWith('pos-1', 'user-1', 4.5);
  });

  it('serves multi-chain DEX OHLCV, dex-pairs, Freqtrade/CSV dataset download, and strategy executions', async () => {
    const { accessToken } = generateTokens({ sub: 'user-1', role: 'user' });
    const app = express();
    app.use(express.json());
    app.use('/analytics', analyticsRouter);
    app.use('/strategies', strategiesRouter);

    // 1) Multi-chain DEX OHLCV + dexPairs
    mockGetCandles.mockResolvedValueOnce({
      status: 'success',
      data: [{ timestamp: 1700000000, open: 1, high: 1.2, low: 0.9, close: 1.1, volume: 100 }],
      dataSource: 'dexscreener',
    });
    mockSearchPairs.mockResolvedValueOnce([
      {
        chainId: 'base',
        dexId: 'uniswap',
        pairAddress: '0xpool',
        baseToken: { symbol: 'AERO' },
        quoteToken: { symbol: 'USDC' },
        priceUsd: '1.1',
        liquidity: { usd: 500000 },
        volume: { h24: 100000 },
        priceChange: { h24: 5.2 },
      },
    ]);

    const ohlcvRes = await request(app)
      .get('/analytics/ohlcv?symbol=AERO/USDC&timeframe=1h&exchange=dex&chain=base')
      .set('Authorization', `Bearer ${accessToken}`);
    expect(ohlcvRes.status).toBe(200);
    expect(ohlcvRes.body.data).toHaveLength(1);
    expect(ohlcvRes.body.dexPairs[0].chainId).toBe('base');

    // 2) Dataset download (CSV)
    mockGetOHLCVFromExchange.mockResolvedValueOnce([
      [1700000000000, 2.0, 2.2, 1.9, 2.1, 50],
    ]);
    const csvRes = await request(app)
      .get('/analytics/datasets/download?symbol=CELO/USDC&timeframe=1h&limit=100&source=cex&exchange=binance&format=csv')
      .set('Authorization', `Bearer ${accessToken}`);
    expect(csvRes.status).toBe(200);
    expect(csvRes.text).toContain('timestamp_ms,iso_time,open,high,low,close,volume');
    expect(csvRes.text).toContain('1700000000000');

    // 3) Strategy executions list
    mockPoolQuery.mockResolvedValueOnce({
      rows: [
        {
          id: 'exec-1',
          strategy_id: 'strat-1',
          strategy_name: 'RSI Bot',
          status: 'active',
          deployment_config: { tradingPair: 'CELO/USDC' },
          real_trading_enabled: true,
          started_at: new Date(),
          stopped_at: null,
        },
      ],
    });
    const execRes = await request(app)
      .get('/strategies/executions')
      .set('Authorization', `Bearer ${accessToken}`);
    expect(execRes.status).toBe(200);
    expect(execRes.body.data.executions[0].strategyName).toBe('RSI Bot');
  });

  it('ingests Telegram SIGNAL alerts and acts via /act (spot) or /twap (algo_jobs)', async () => {
    // 1) Ingest SIGNAL BUY CELO/USDC 12 binance
    mockPoolQuery
      .mockResolvedValueOnce({ rows: [{ id: 'user-1' }] }) // findUserByChatId
      .mockResolvedValueOnce({ rows: [] }); // insert yuki_telegram_signals

    const sigRes = await yukiTelegramService.handleWebhookUpdate({
      message: { chat: { id: 999 }, text: 'SIGNAL BUY CELO/USDC 12 binance' },
    });
    expect(sigRes.handled).toBe(true);
    expect(sigRes.reply).toContain('Signal Queued');
    const idMatch = sigRes.reply?.match(/Signal Queued \(([A-F0-9]+)\)/);
    const sigId = idMatch?.[1] || '';
    expect(sigId).toHaveLength(8);

    // 2) Act via callback_query act:<sigId>
    mockPoolQuery
      .mockResolvedValueOnce({ rows: [{ id: 'user-1' }] }) // findUserByChatId
      .mockResolvedValueOnce({
        rowCount: 1,
        rows: [{ id: sigId, user_id: 'user-1', symbol: 'CELO/USDC', side: 'buy', amount: '12', exchange: 'binance' }],
      }) // claim signal
      .mockResolvedValueOnce({ rows: [{ id: 'cred-1', exchange: 'binance' }] }) // cred lookup
      .mockResolvedValueOnce({ rows: [] }) // getRiskSettings
      .mockResolvedValueOnce({ rows: [{ daily_vol: 0 }] }) // 24h vol
      .mockResolvedValueOnce({ rows: [] }); // update executed_order_id

    mockPlaceMarketOrderForCredential.mockResolvedValueOnce({ orderId: 'ex-tg-1' });

    const actRes = await yukiTelegramService.handleWebhookUpdate({
      callback_query: { data: `act:${sigId}`, message: { chat: { id: 999 } } },
    });
    expect(actRes.reply).toContain('Executed signal');
    expect(mockPlaceMarketOrderForCredential).toHaveBeenCalledWith(
      'cred-1',
      'user-1',
      'CELO/USDC',
      'buy',
      12,
      `tg-sig:${sigId}`
    );

    // 3) Schedule another signal as TWAP (/twap <sigId> 2 10)
    mockPoolQuery
      .mockResolvedValueOnce({ rows: [{ id: 'user-1' }] }) // findUserByChatId
      .mockResolvedValueOnce({
        rowCount: 1,
        rows: [{ id: 'SIG2', user_id: 'user-1', symbol: 'CELO/USDC', side: 'sell', amount: '10', exchange: null }],
      }) // claim signal
      .mockResolvedValueOnce({ rows: [] }) // algo slice 1
      .mockResolvedValueOnce({ rows: [] }); // algo slice 2

    const twapRes = await yukiTelegramService.handleWebhookUpdate({
      message: { chat: { id: 999 }, text: '/twap SIG2 2 10' },
    });
    expect(twapRes.reply).toContain('Scheduled TWAP for signal');
    expect(twapRes.reply).toContain('2 slices');
  });
});
