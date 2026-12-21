/**
 * CoinGecko Adapter
 * Fallback market data source for prices and historical data
 * Priority: 3 (Good coverage, external source)
 */

import { BaseAdapter, getErrorMessage } from "./base-adapter";
import { type AdapterResponse, type NormalizedData, type BaseAdapterConfig } from "../types";

export class CoinGeckoAdapter extends BaseAdapter {
  private static requestQueue: Promise<void> = Promise.resolve();
  private static nextRequestAt = 0;
  private static cooldownUntil = 0;

  supportsDataType(dataType: string): boolean {
    return dataType === "price" || dataType === "risk";
  }

  private baseUrl = "https://api.coingecko.com/api/v3";
  private apiKey?: string;
  private readonly minimumRequestIntervalMs = 1000;

  constructor(config: BaseAdapterConfig) {
    super("coingecko", config);
    this.apiKey = config.apiKey || process.env.COINGECKO_API_KEY;
  }

  protected onRateLimited(retryAfterMs: number): void {
    const retryAt = Date.now() + retryAfterMs;
    CoinGeckoAdapter.cooldownUntil = Math.max(CoinGeckoAdapter.cooldownUntil, retryAt);
    CoinGeckoAdapter.nextRequestAt = Math.max(
      CoinGeckoAdapter.nextRequestAt,
      retryAt + this.minimumRequestIntervalMs
    );
  }

  private async makeCoinGeckoRequest<T>(url: string): Promise<T> {
    let release!: () => void;
    const previousRequest = CoinGeckoAdapter.requestQueue;
    CoinGeckoAdapter.requestQueue = new Promise<void>((resolve) => {
      release = resolve;
    });

    await previousRequest;
    try {
      const waitUntil = Math.max(
        CoinGeckoAdapter.nextRequestAt,
        CoinGeckoAdapter.cooldownUntil
      );
      const delay = waitUntil - Date.now();
      if (delay > 0) {
        await new Promise((resolve) => setTimeout(resolve, delay));
      }

      CoinGeckoAdapter.nextRequestAt = Date.now() + this.minimumRequestIntervalMs;
      const headers = this.apiKey
        ? { "x-cg-demo-api-key": this.apiKey }
        : undefined;
      return await this.makeRequest<T>(url, headers ? { headers } : undefined);
    } finally {
      release();
    }
  }

  async fetch(
    dataType: string,
    params: any
  ): Promise<AdapterResponse<NormalizedData | NormalizedData[]>> {
    const startTime = Date.now();

    try {
      if (dataType === "price") {
        return await this.fetchPrices(params);
      } else if (dataType === "risk") {
        return await this.fetchRiskData(params);
      }

      return {
        success: false,
        error: `Unsupported data type: ${dataType}`,
        timestamp: new Date(),
        latencyMs: Date.now() - startTime,
      };
    } catch (error) {
      return {
        success: false,
        error: getErrorMessage(error),
        timestamp: new Date(),
        latencyMs: Date.now() - startTime,
      };
    }
  }

  private async fetchPrices(params: any): Promise<AdapterResponse<NormalizedData[]>> {
    const startTime = Date.now();
    const symbols = params?.symbols;
    if (
      !Array.isArray(symbols) ||
      symbols.length === 0 ||
      !symbols.every((symbol: unknown) => typeof symbol === "string" && symbol.trim().length > 0)
    ) {
      return {
        success: false,
        error: "Price requests require a non-empty symbols array.",
        timestamp: new Date(),
        latencyMs: Date.now() - startTime,
      };
    }

    const cacheKey = `coingecko:prices:${symbols.join(",")}`;
    const cached = this.getCache(cacheKey);
    if (cached) {
      return {
        success: true,
        data: cached,
        timestamp: new Date(),
        latencyMs: Date.now() - startTime,
      };
    }

    try {
      const ids = this.getCoinGeckoIds(symbols);
      const url = `${this.baseUrl}/simple/price?ids=${ids.join(",")}&vs_currencies=usd&include_market_cap=true&include_24hr_vol=true&include_24hr_change=true`;

      const response = await this.makeCoinGeckoRequest<any>(url);

      const results: NormalizedData[] = [];

      for (const symbol of symbols) {
        const coinId = this.getCoinGeckoId(symbol);
        const priceData = response[coinId];

        if (priceData) {
          results.push({
            id: `coingecko:${symbol}:${Date.now()}`,
            source: "coingecko",
            timestamp: new Date().toISOString(),
            dataType: "price",
            asset: {
              symbol,
              chain: "multi",
              address: coinId,
            },
            value: priceData.usd,
            metadata: {
              confidence: 0.85, // External source, good but not on-chain
              source24hVolume: priceData.usd_24h_vol,
              source24hChange: priceData.usd_24h_change,
            },
          });
        }
      }

      this.setCache(cacheKey, results, 60);

      return {
        success: results.length > 0,
        data: results,
        ...(results.length === 0
          ? { error: `CoinGecko returned no price data for requested symbols: ${symbols.join(", ")}` }
          : {}),
        timestamp: new Date(),
        latencyMs: Date.now() - startTime,
      };
    } catch (error) {
      return {
        success: false,
        error: getErrorMessage(error),
        timestamp: new Date(),
        latencyMs: Date.now() - startTime,
      };
    }
  }

  private async fetchRiskData(params: any): Promise<AdapterResponse<NormalizedData>> {
    const startTime = Date.now();
    const { protocol } = params;

    // CoinGecko provides security scores for some protocols
    try {
      const url = `${this.baseUrl}/search?query=${protocol}`;
      const response = await this.makeCoinGeckoRequest<any>(url);

      // CoinGecko doesn't have direct risk data, would need integration with other sources
      return {
        success: false,
        error: "Risk data not available from CoinGecko",
        timestamp: new Date(),
        latencyMs: Date.now() - startTime,
      };
    } catch (error) {
      return {
        success: false,
        error: getErrorMessage(error),
        timestamp: new Date(),
        latencyMs: Date.now() - startTime,
      };
    }
  }

  private getCoinGeckoIds(symbols: string[]): string[] {
    return symbols.map((s) => this.getCoinGeckoId(s));
  }

  private getCoinGeckoId(symbol: string): string {
    const mapping: Record<string, string> = {
      BTC: "bitcoin",
      ETH: "ethereum",
      BNB: "binancecoin",
      LTC: "litecoin",
      AVAX: "avalanche-2",
      MATIC: "matic-network",
      OP: "optimism",
      ARB: "arbitrum",
      SOL: "solana",
      XRP: "ripple",
      USDC: "usd-coin",
      CUSD: "celo-dollar",
      CELO: "celo",
      CKES: "celo-kenyan-shilling",
      DAI: "dai",
      USDT: "tether",
      CEUR: "celo-euro",
    };

    return mapping[symbol.trim().toUpperCase()] || symbol.trim().toLowerCase();
  }
}
