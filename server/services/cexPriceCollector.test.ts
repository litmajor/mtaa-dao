import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";

vi.mock("./ccxtService", () => {
  class CCXTSymbolError extends Error {
    code = "BadSymbol";
  }
  return {
    CCXTSymbolError,
    ccxtService: { getTickerFromExchange: vi.fn() },
  };
});

vi.mock("./symbolUniverseService", () => ({
  symbolUniverseService: {
    getSupportedPairs: vi.fn(),
    getFallbackPairs: vi.fn(),
  },
}));

vi.mock("../core/consolidation/DataCacheConsolidation", () => ({
  cacheManager: {
    getCache: () => ({ getPrice: vi.fn(), setPrice: vi.fn() }),
  },
}));

import { CEXPriceCollector } from "./cexPriceCollector";
import { CCXTSymbolError, ccxtService } from "./ccxtService";
import { symbolUniverseService } from "./symbolUniverseService";

describe("CEXPriceCollector unsupported pairs", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("preserves unsupported-symbol errors so configured fallback pairs are considered", async () => {
    vi.mocked(ccxtService.getTickerFromExchange).mockRejectedValueOnce(
      new CCXTSymbolError("Symbol CCOP/USD is not supported on binance")
    );
    vi.mocked(symbolUniverseService.getFallbackPairs).mockReturnValue([]);

    const collector = new CEXPriceCollector({} as Pool);
    const result = await collector.fetchExchangePrices("binance", ["CCOP/USD"]);

    expect(symbolUniverseService.getFallbackPairs).toHaveBeenCalledWith(
      "CCOP/USD",
      "binance"
    );
    expect(result.pairsFailed).toBe(1);
  });

  it("skips CELO/CGLD and CCOP/USD pairs before fetching exchange prices", async () => {
    const collector = new CEXPriceCollector({} as Pool);
    const result = await collector.fetchExchangePrices("binance", [
      "CELO/USDT",
      "CGLD/USD",
      "ETH/CELO",
      "CCOP/USD",
      "BTC/USDT",
    ]);

    expect(ccxtService.getTickerFromExchange).toHaveBeenCalledTimes(1);
    expect(ccxtService.getTickerFromExchange).toHaveBeenCalledWith(
      "binance",
      "BTC/USDT"
    );
    expect(result.pairsProcessed).toBe(0);
    expect(result.pairsFailed).toBe(1);
  });
});
