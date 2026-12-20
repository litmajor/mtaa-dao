import { pool } from '../db';
import { ccxtService } from './ccxtService';
import { cexRiskService } from './cexRiskService';
import { logger } from '../utils/logger';
import { unifiedStatsUpdater } from './unifiedStatsUpdater';

export interface ExecuteCexArbitrageInput {
  userId: string;
  symbol: string;
  amount: number;
  buyCredentialId: string;
  sellCredentialId: string;
  minNetProfitPct?: number;
  idempotencyKey?: string;
}

export interface ExecuteCexArbitrageResult {
  status: 'completed' | 'partial_unhedged';
  symbol: string;
  amount: number;
  buyExchange: string;
  sellExchange: string;
  buyPrice: number;
  sellPrice: number;
  estimatedNetProfitPct: number;
  buyLeg: any;
  sellLeg: any;
  warning?: string;
}

const ESTIMATED_ROUND_TRIP_FEE_PCT = 0.2; // 0.1% taker fee per leg

export class CexArbitrageExecutor {
  async execute(input: ExecuteCexArbitrageInput): Promise<ExecuteCexArbitrageResult> {
    if (input.buyCredentialId === input.sellCredentialId) {
      throw new Error('buyCredentialId and sellCredentialId must be distinct exchange accounts');
    }
    const minNetProfitPct = input.minNetProfitPct ?? 0.2;

    const credRes = await pool.query(
      `SELECT id, exchange FROM cex_credentials
       WHERE id = ANY($1::uuid[]) AND user_id = $2 AND is_active = true`,
      [[input.buyCredentialId, input.sellCredentialId], input.userId]
    );

    const buyCred = credRes.rows.find((r: any) => String(r.id) === input.buyCredentialId);
    const sellCred = credRes.rows.find((r: any) => String(r.id) === input.sellCredentialId);
    if (!buyCred || !sellCred) {
      throw new Error('One or both CEX credentials were not found or are inactive');
    }

    const buyExchange = String(buyCred.exchange).toLowerCase();
    const sellExchange = String(sellCred.exchange).toLowerCase();

    // 1) Verify live spread on both exchanges
    const [buyTicker, sellTicker] = await Promise.all([
      ccxtService.fetchTicker(input.symbol, buyExchange),
      ccxtService.fetchTicker(input.symbol, sellExchange),
    ]);

    const buyPrice = Number((buyTicker as any)?.ask ?? (buyTicker as any)?.last ?? 0);
    const sellPrice = Number((sellTicker as any)?.bid ?? (sellTicker as any)?.last ?? 0);
    if (buyPrice <= 0 || sellPrice <= 0) {
      throw new Error('Live ask/bid prices unavailable for arbitrage check');
    }

    const grossSpreadPct = ((sellPrice - buyPrice) / buyPrice) * 100;
    const estimatedNetProfitPct = Number((grossSpreadPct - ESTIMATED_ROUND_TRIP_FEE_PCT).toFixed(4));
    if (estimatedNetProfitPct < minNetProfitPct) {
      throw new Error(
        `Net spread ${estimatedNetProfitPct}% is below minimum required ${minNetProfitPct}%`
      );
    }

    // 2) Verify sufficient balances on both legs
    const [baseAsset, quoteAsset] = input.symbol.split('/');
    const [buyBalances, sellBalances] = await Promise.all([
      ccxtService.getBalancesForCredential(input.buyCredentialId, input.userId),
      ccxtService.getBalancesForCredential(input.sellCredentialId, input.userId),
    ]);

    const quoteFree = Number((buyBalances as any)?.[quoteAsset]?.free ?? 0);
    const baseFree = Number((sellBalances as any)?.[baseAsset]?.free ?? 0);
    const requiredQuote = input.amount * buyPrice;
    if (quoteFree < requiredQuote) {
      throw new Error(`Insufficient ${quoteAsset} on ${buyExchange}: need ${requiredQuote.toFixed(4)}, have ${quoteFree}`);
    }
    if (baseFree < input.amount) {
      throw new Error(`Insufficient ${baseAsset} on ${sellExchange}: need ${input.amount}, have ${baseFree}`);
    }

    // 3) Enforce user DB risk limits on both legs before submitting either order
    await cexRiskService.enforceOrderRisk({
      userId: input.userId,
      symbol: input.symbol,
      amount: input.amount,
      priceUsd: buyPrice,
    });
    await cexRiskService.enforceOrderRisk({
      userId: input.userId,
      symbol: input.symbol,
      amount: input.amount,
      priceUsd: sellPrice,
    });

    const baseKey = input.idempotencyKey || `arb:${input.userId}:${input.symbol}:${Date.now()}`;

    // 4) Execute both legs concurrently
    const [buySettlement, sellSettlement] = await Promise.allSettled([
      ccxtService.placeMarketOrderForCredential(
        input.buyCredentialId,
        input.userId,
        input.symbol,
        'buy',
        input.amount,
        `${baseKey}:buy`
      ),
      ccxtService.placeMarketOrderForCredential(
        input.sellCredentialId,
        input.userId,
        input.symbol,
        'sell',
        input.amount,
        `${baseKey}:sell`
      ),
    ]);

    const buyOk = buySettlement.status === 'fulfilled';
    const sellOk = sellSettlement.status === 'fulfilled';

    if (!buyOk && !sellOk) {
      throw new Error(
        `Both arbitrage legs failed: buy=${(buySettlement as PromiseRejectedResult).reason?.message}; sell=${(sellSettlement as PromiseRejectedResult).reason?.message}`
      );
    }

    if (buyOk && sellOk) {
      unifiedStatsUpdater.emitTradeEvent(input.userId, requiredQuote + input.amount * sellPrice);
      return {
        status: 'completed',
        symbol: input.symbol,
        amount: input.amount,
        buyExchange,
        sellExchange,
        buyPrice,
        sellPrice,
        estimatedNetProfitPct,
        buyLeg: buySettlement.value,
        sellLeg: sellSettlement.value,
      };
    }

    const warning = !buyOk
      ? `Sell leg filled on ${sellExchange} but buy leg failed on ${buyExchange}: ${(buySettlement as PromiseRejectedResult).reason?.message}`
      : `Buy leg filled on ${buyExchange} but sell leg failed on ${sellExchange}: ${(sellSettlement as PromiseRejectedResult).reason?.message}`;

    logger.error('[CexArbitrageExecutor] Partial unhedged arbitrage execution', {
      userId: input.userId,
      symbol: input.symbol,
      warning,
    });

    return {
      status: 'partial_unhedged',
      symbol: input.symbol,
      amount: input.amount,
      buyExchange,
      sellExchange,
      buyPrice,
      sellPrice,
      estimatedNetProfitPct,
      buyLeg: buyOk ? buySettlement.value : { error: (buySettlement as PromiseRejectedResult).reason?.message },
      sellLeg: sellOk ? sellSettlement.value : { error: (sellSettlement as PromiseRejectedResult).reason?.message },
      warning,
    };
  }
}

export const cexArbitrageExecutor = new CexArbitrageExecutor();
