/**
 * Inflows Router - V1 Canonical Endpoint
 * 
 * Shared operations between deposits and withdrawals:
 * - Stable asset discovery and metadata
 * - Exchange rates and pricing
 * - Provider fees and limits
 * 
 * Endpoints (3):
 * GET    /inflows/stable-assets        List stable assets (USDC, USDT, DAI, etc)
 * GET    /inflows/rates                Get exchange rates
 * GET    /inflows/providers            List payment providers
 * 
 * Referenced by:
 * - /v1/wallets/deposits/stable-assets (redirects here)
 * - /v1/wallets/withdrawals/stable-assets (redirects here)
 */

import express, { type Request, type Response, type NextFunction } from 'express';
import { isAuthenticated } from '../../../auth';
import { exchangeRateService } from '../../../services/exchangeRateService';
import { priceOracle, type ValuationPrice } from '../../../services/priceOracle';

const router = express.Router({ mergeParams: true });

/**
 * GET /inflows/stable-assets
 * List stable assets and their properties
 * 
 * Canonical endpoint for stable-asset discovery
 * Used by both deposits and withdrawals
 */
router.get(
  '/stable-assets',
  isAuthenticated,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = (req as any).user?.id || (req as any).user?.claims?.sub;

      res.json({
        success: true,
        data: {
          assets: [
            {
              symbol: 'USDC',
              name: 'USD Coin',
              decimal: 6,
              chains: ['ethereum', 'polygon', 'arbitrum', 'optimism', 'base'],
              description: 'Circle-issued USD stablecoin',
            },
            {
              symbol: 'USDT',
              name: 'Tether USD',
              decimal: 6,
              chains: ['ethereum', 'polygon', 'arbitrum', 'optimism', 'tron', 'solana'],
              description: 'Tether-issued USD stablecoin',
            },
            {
              symbol: 'DAI',
              name: 'DAI Stablecoin',
              decimal: 18,
              chains: ['ethereum', 'polygon', 'arbitrum', 'optimism'],
              description: 'MakerDAO decentralized stablecoin',
            },
            {
              symbol: 'BUSD',
              name: 'Binance USD',
              decimal: 18,
              chains: ['ethereum', 'binance', 'polygon'],
              description: 'Binance-issued USD stablecoin',
            },
            {
              symbol: 'CUSD',
              name: 'Celo Dollar',
              decimal: 18,
              chains: ['celo'],
              description: 'Native Celo stablecoin',
            },
          ],
          timestamp: new Date().toISOString(),
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * GET /inflows/rates
 * Oracle-backed FX & asset rates:
 * - KES/USD via ExchangeRateService (Celo Mento SortedOracles -> Chainlink KES/USD -> exchangerate-api)
 * - CELO/USD & cUSD/USD via priceOracle.getValuationPrice (Chainlink + quorum + liquidity floor + circuit breaker)
 * - cUSD is null with a per-asset error when its trusted valuation is unavailable; no peg fallback is used
 * - EUR/GBP/ZAR via exchangerate-api.com (no silent hardcoded fiat fallbacks)
 */

interface FiatRatesCache {
  rates: Partial<Record<'EUR' | 'GBP' | 'ZAR', number>>;
  timestamp: number;
}

const FIAT_CACHE_TTL_MS = 30 * 60 * 1000;
let fiatRatesCache: FiatRatesCache | null = null;

async function fetchSecondaryFiatRates(): Promise<Partial<Record<'EUR' | 'GBP' | 'ZAR', number>>> {
  if (fiatRatesCache && Date.now() - fiatRatesCache.timestamp < FIAT_CACHE_TTL_MS) {
    return fiatRatesCache.rates;
  }

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 5000);
    const response = await fetch('https://api.exchangerate-api.com/v4/latest/USD', {
      signal: controller.signal,
    });
    clearTimeout(timeoutId);
    if (!response.ok) return fiatRatesCache?.rates ?? {};

    const payload = await response.json();
    const next: Partial<Record<'EUR' | 'GBP' | 'ZAR', number>> = {};
    for (const code of ['EUR', 'GBP', 'ZAR'] as const) {
      const parsed = Number(payload?.rates?.[code]);
      if (Number.isFinite(parsed) && parsed > 0) {
        next[code] = Math.round(parsed * 10_000) / 10_000;
      }
    }
    fiatRatesCache = { rates: next, timestamp: Date.now() };
    return next;
  } catch (error) {
    console.warn('[InflowsRates] Failed to fetch secondary fiat rates:', error);
    return fiatRatesCache?.rates ?? {};
  }
}

router.get(
  '/rates',
  isAuthenticated,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const baseCurrency = ((req.query.base as string) || 'USD').toUpperCase();

      const [kesResult, celoValuation, cusdValuation, stablecoinValuations, fiatRates] = await Promise.all([
        exchangeRateService
          .getUSDtoKESRate()
          .then((rate) => ({ rate, error: null as string | null }))
          .catch((err) => ({ rate: null as number | null, error: err instanceof Error ? err.message : String(err) })),
        priceOracle.getValuationPrice('CELO').catch(() => null),
        priceOracle.getValuationPrice('cUSD').catch(() => null),
        priceOracle.getValuationPrices(['USDC', 'USDT', 'DAI', 'BUSD'])
          .catch(() => new Map<string, ValuationPrice>()),
        fetchSecondaryFiatRates(),
      ]);

      const celoCircuit = priceOracle.getValuationCircuitStatus('CELO');
      const kesCache = exchangeRateService.getCacheInfo();

      const cusdPrice = cusdValuation ? cusdValuation.priceUsd : null;
      const cusdSource = cusdValuation
        ? {
            rate: cusdValuation.priceUsd,
            kind: 'usd_per_token' as const,
            source: cusdValuation.sourcesUsed.map((s) => s.source).join('+') || 'oracle',
            confidence: cusdValuation.confidence,
            availability: 'available' as const,
            chainlink: cusdValuation.chainlink,
            asOf: cusdValuation.asOf.toISOString(),
          }
        : {
            rate: null,
            kind: 'usd_per_token' as const,
            source: 'unavailable',
            confidence: 'none',
            availability: 'unavailable' as const,
            error: 'Trusted cUSD/USD oracle valuation is unavailable',
          };
      const stablecoinSource = (symbol: 'USDC' | 'USDT' | 'DAI' | 'BUSD') => {
          const valuation = stablecoinValuations.get(symbol);
          return valuation
            ? {
                rate: valuation.priceUsd,
                kind: 'usd_per_token' as const,
                source: valuation.sourcesUsed.map((source) => source.source).join('+'),
                confidence: valuation.confidence,
                availability: 'available' as const,
                chainlink: valuation.chainlink,
                asOf: valuation.asOf.toISOString(),
              }
            : {
                rate: null,
                kind: 'usd_per_token' as const,
                source: 'unavailable',
                confidence: 'none',
                availability: 'unavailable' as const,
                error: `Trusted ${symbol}/USD oracle valuation is unavailable`,
              };
      };
      const rates: Record<string, number | null> = {
          USDC: stablecoinValuations.get('USDC')?.priceUsd ?? null,
          USDT: stablecoinValuations.get('USDT')?.priceUsd ?? null,
          DAI: stablecoinValuations.get('DAI')?.priceUsd ?? null,
          BUSD: stablecoinValuations.get('BUSD')?.priceUsd ?? null,
        cUSD: cusdPrice,
        CUSD: cusdPrice,
        CELO: celoValuation ? celoValuation.priceUsd : null,
        KES: kesResult.rate,
        EUR: fiatRates.EUR ?? null,
        GBP: fiatRates.GBP ?? null,
        ZAR: fiatRates.ZAR ?? null,
      };

      const sources: Record<
        string,
        {
          rate: number | null;
          kind: 'fiat_per_usd' | 'usd_per_token';
          source: string;
          confidence?: string;
          availability?: 'available' | 'unavailable';
          error?: string;
          frozen?: boolean;
          chainlink?: unknown;
          asOf?: string;
        }
      > = {
        USDC: stablecoinSource('USDC'),
        USDT: stablecoinSource('USDT'),
        DAI: stablecoinSource('DAI'),
        BUSD: stablecoinSource('BUSD'),
        cUSD: cusdSource,
        CUSD: cusdSource,
        CELO: celoValuation
          ? {
              rate: celoValuation.priceUsd,
              kind: 'usd_per_token',
              source:
                celoValuation.chainlink && celoValuation.chainlink.status !== 'unavailable'
                  ? `chainlink+${celoValuation.sourcesUsed.map((s) => s.source).join('+')}`
                  : celoValuation.sourcesUsed.map((s) => s.source).join('+') || 'price_oracle',
              confidence: celoValuation.confidence,
              frozen: celoCircuit.frozen,
              chainlink: celoValuation.chainlink,
              asOf: celoValuation.asOf.toISOString(),
            }
          : {
              rate: null,
              kind: 'usd_per_token',
              source: celoCircuit.frozen ? 'circuit_breaker_frozen' : 'unavailable',
              confidence: 'none',
              frozen: celoCircuit.frozen,
            },
        KES: {
          rate: kesResult.rate,
          kind: 'fiat_per_usd',
          source: kesCache.source || (kesResult.rate ? 'exchange_rate_service' : 'unavailable'),
          confidence: kesResult.rate ? 'high' : 'none',
        },
        EUR: {
          rate: fiatRates.EUR ?? null,
          kind: 'fiat_per_usd',
          source: fiatRates.EUR ? 'exchangerate_api' : 'unavailable',
        },
        GBP: {
          rate: fiatRates.GBP ?? null,
          kind: 'fiat_per_usd',
          source: fiatRates.GBP ? 'exchangerate_api' : 'unavailable',
        },
        ZAR: {
          rate: fiatRates.ZAR ?? null,
          kind: 'fiat_per_usd',
          source: fiatRates.ZAR ? 'exchangerate_api' : 'unavailable',
        },
      };

      res.json({
        success: true,
        data: {
          base: baseCurrency,
          rates,
          sources,
          errors: {
            ...(!cusdValuation ? { cUSD: 'Trusted cUSD/USD oracle valuation is unavailable' } : {}),
            ...(['USDC', 'USDT', 'DAI', 'BUSD'] as const).reduce<Record<string, string>>((errors, symbol) => {
              if (!stablecoinValuations.has(symbol)) {
                errors[symbol] = `Trusted ${symbol}/USD oracle valuation is unavailable`;
              }
              return errors;
            }, {}),
          },
          kesError: kesResult.error,
          cached: Boolean(kesCache.ageSeconds !== null || fiatRatesCache),
          cacheAge: kesCache.ageSeconds !== null ? kesCache.ageSeconds * 1000 : 0,
          timestamp: new Date().toISOString(),
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * GET /inflows/providers
 * List available payment providers with their details
 * 
 * Used by both deposits and withdrawals to show available methods
 */
router.get(
  '/providers',
  isAuthenticated,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      res.json({
        success: true,
        data: {
          providers: [
            {
              id: 'stripe',
              name: 'Stripe',
              type: 'onramp',
              currencies: ['USD', 'EUR', 'GBP'],
              minAmount: '10',
              maxAmount: '5000',
              fee: {
                percentage: 2.5,
                fixed: '0.30',
              },
              settlementTime: '1-3 days',
              description: 'Credit/Debit cards worldwide',
              supportedCountries: 195,
            },
            {
              id: 'kotanipay',
              name: 'Kotanipay',
              type: 'onramp',
              currencies: ['USD', 'KES'],
              minAmount: '5',
              maxAmount: '2500',
              fee: {
                percentage: 3.5,
                fixed: '0.00',
              },
              settlementTime: '30 minutes',
              description: 'East Africa payment method',
              supportedCountries: 5,
            },
            {
              id: 'mpesa',
              name: 'M-Pesa',
              type: 'onramp',
              currencies: ['KES'],
              minAmount: '1',
              maxAmount: '500',
              fee: {
                percentage: 1.0,
                fixed: '0.00',
              },
              settlementTime: 'Instant',
              description: 'Mobile money (Kenya)',
              supportedCountries: 1,
            },
            {
              id: 'bank_transfer',
              name: 'Bank Transfer',
              type: 'offramp',
              currencies: ['USD', 'EUR', 'GBP', 'ZAR', 'KES'],
              minAmount: '50',
              maxAmount: '10000',
              fee: {
                percentage: 0.5,
                fixed: '5.00',
              },
              settlementTime: '1-5 business days',
              description: 'Direct bank transfer to any account',
              supportedCountries: 150,
            },
            {
              id: 'wallet_transfer',
              name: 'Wallet Transfer',
              type: 'transfer',
              currencies: ['USDC', 'USDT', 'ETH', 'CELO'],
              minAmount: '0.01',
              maxAmount: 'unlimited',
              fee: {
                percentage: 0.0,
                fixed: 'network',
              },
              settlementTime: '5-60 seconds',
              description: 'Send/receive from any Web3 wallet',
              supportedCountries: 195,
            },
          ],
          timestamp: new Date().toISOString(),
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

export default router;
