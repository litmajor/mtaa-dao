/**
 * Moola Market Adapter
 * Lending protocol data source for interest rates and utilization
 * Priority: 4 (Protocol-specific rates, utilization data)
 */

import { ethers } from "ethers";
import { BaseAdapter } from "./base-adapter";
import { ResilientRpcProvider } from "../../../../services/resilientRpcProvider";
import type { AdapterResponse, NormalizedData, BaseAdapterConfig } from "../types";
import { TokenRegistry } from "../../../../../shared/tokenRegistry";

const MOOLA_RATIO_SCALE = 1_000_000_000_000n;

export function normalizeMoolaSymbols(symbols: readonly string[]): string[] {
  return [...new Set(symbols.map((symbol) => symbol.trim().toUpperCase()).filter(Boolean))].sort();
}

export function moolaOracleRatioToUsd(assetCeloUnits: bigint, celoCeloUnits: bigint, celoUsd: number): number {
  if (assetCeloUnits <= 0n || celoCeloUnits <= 0n || !Number.isFinite(celoUsd) || celoUsd <= 0) {
    throw new Error("Invalid Moola oracle ratio");
  }
  const scaledRatio = Number((assetCeloUnits * MOOLA_RATIO_SCALE) / celoCeloUnits) / Number(MOOLA_RATIO_SCALE);
  const priceUsd = scaledRatio * celoUsd;
  if (!Number.isFinite(priceUsd) || priceUsd <= 0) throw new Error("Invalid Moola USD price");
  return priceUsd;
}

export class MoolaAdapter extends BaseAdapter {
  supportsDataType(dataType: string, params?: unknown): boolean {
    const request = params && typeof params === "object" ? params as Record<string, unknown> : {};
    const requestedAssets = dataType === "price"
      ? Array.isArray(request.symbols)
        ? request.symbols
        : typeof request.symbol === "string"
          ? [request.symbol]
          : []
      : dataType === "apy" && Array.isArray(request.assets)
        ? request.assets
        : [];

    if (dataType !== "price" && dataType !== "apy") return false;

    const celoTokens = TokenRegistry.getCeloDEXTokens();
    return requestedAssets.some(
      (asset) =>
        typeof asset === "string" &&
        !!celoTokens.get(asset.trim().toUpperCase())?.address.mainnet
    );
  }

  private readonly lendingPoolAddress = "0x970b12522CA9b4054807a2c5B736149a5BE6f670";
  private readonly priceOracleAddress = "0xBa2224905Ad3CDbA6c1b764CD62FDa52bd524d29";
  private readonly celoUsdFeedAddress = "0x0568fD19986748cEfF3301e55c0eb1E729E0Ab7e";
  private readonly rpc: ResilientRpcProvider;
  private celoUsdDecimals: number | null = null;

  constructor(config: BaseAdapterConfig) {
    super("moola", config);
    const rpcUrl = config.rpcUrl || process.env.CELO_RPC_URL || "https://forno.celo.org";
    const fallbackUrl = process.env.CELO_RPC_FALLBACK_URL || process.env.CELO_RPC_FALLBACK;
    this.rpc = new ResilientRpcProvider({
      primary: { name: "celo-primary", httpUrl: rpcUrl },
      ...(fallbackUrl ? { fallback: { name: "celo-fallback", httpUrl: fallbackUrl } } : {}),
      createProvider: (url) => new ethers.JsonRpcProvider(url, 42220, { staticNetwork: true }),
    });
  }

  async fetch(
    dataType: string,
    params: any
  ): Promise<AdapterResponse<NormalizedData | NormalizedData[]>> {
    const startTime = Date.now();

    try {
      if (dataType === "apy") {
        return await this.fetchAPY(params);
      } else if (dataType === "price") {
        return await this.fetchPrices(params);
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
        error: (error as Error).message,
        timestamp: new Date(),
        latencyMs: Date.now() - startTime,
      };
    }
  }

  private async fetchAPY(params: any): Promise<AdapterResponse<NormalizedData[]>> {
    const startTime = Date.now();
    const assets = params?.assets;
    if (
      !Array.isArray(assets) ||
      !assets.every((asset: unknown) => typeof asset === "string")
    ) {
      return {
        success: false,
        error: "APY requests require an assets array.",
        timestamp: new Date(),
        latencyMs: Date.now() - startTime,
      };
    }

    const normalizedAssets = normalizeMoolaSymbols(assets);
    const cacheKey = `moola:apy:${normalizedAssets.join(",")}`;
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
      const celoTokens = TokenRegistry.getCeloDEXTokens();
      const matchingAssets = normalizedAssets.filter((symbol) => !!celoTokens.get(symbol)?.address.mainnet);
      if (matchingAssets.length === 0) {
        return {
          success: false,
          error: "No matching Celo reserve assets",
          timestamp: new Date(),
          latencyMs: Date.now() - startTime,
        };
      }
      const results: NormalizedData[] = [];

      for (const symbol of matchingAssets) {
        const token = celoTokens.get(symbol);
        if (!token) continue;
        const address = token.address.mainnet;
        if (!address) continue;

        let reserve: any;
        try {
          reserve = await this.rpc.call((provider) =>
            new ethers.Contract(this.lendingPoolAddress, [
              "function getReserveData(address asset) view returns (uint256 configuration, uint128 liquidityIndex, uint128 variableBorrowIndex, uint128 currentLiquidityRate, uint128 currentVariableBorrowRate, uint128 currentStableBorrowRate, uint40 lastUpdateTimestamp, address aTokenAddress, address stableDebtTokenAddress, address variableDebtTokenAddress, address interestRateStrategyAddress, uint8 id)",
            ], provider).getReserveData(address)
          );
        } catch (error) {
          console.warn(`[moola] Skipping inactive/unavailable reserve ${symbol}:`,
            error instanceof Error ? error.message : String(error));
          continue;
        }
        const supplyApr = this.rayToPercent(reserve.currentLiquidityRate);
        const variableBorrowApr = this.rayToPercent(reserve.currentVariableBorrowRate);
        const stableBorrowApr = this.rayToPercent(reserve.currentStableBorrowRate);

        results.push({
          id: `moola:${symbol}:supply:${Date.now()}`,
          source: "moola",
          timestamp: new Date().toISOString(),
          dataType: "apy",
          asset: { symbol: symbol.toUpperCase(), chain: "celo", address },
          value: supplyApr,
          metadata: { confidence: 0.90, type: "supply", apr: supplyApr },
        });
        results.push({
          id: `moola:${symbol}:borrow:${Date.now()}`,
          source: "moola",
          timestamp: new Date().toISOString(),
          dataType: "apy",
          asset: { symbol: symbol.toUpperCase(), chain: "celo", address },
          value: variableBorrowApr,
          metadata: {
            confidence: 0.90,
            type: "borrow",
            stableApr: stableBorrowApr,
          },
        });
      }

      this.setCache(cacheKey, results, 3600); // Cache for 1 hour

      return {
        success: results.length > 0,
        data: results,
        timestamp: new Date(),
        latencyMs: Date.now() - startTime,
      };
    } catch (error) {
      return {
        success: false,
        error: (error as Error).message,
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

    const normalizedSymbols = normalizeMoolaSymbols(symbols);
    const cacheKey = `moola:prices:${normalizedSymbols.join(",")}`;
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
      const celoTokens = TokenRegistry.getCeloDEXTokens();
      const matchingSymbols = normalizedSymbols.filter((symbol) => !!celoTokens.get(symbol)?.address.mainnet);
      if (matchingSymbols.length === 0) {
        return {
          success: false,
          error: "No matching Celo oracle assets",
          timestamp: new Date(),
          latencyMs: Date.now() - startTime,
        };
      }

      const celoUsd = await this.readCeloUsd();
      const celoAddress = "0x471EcE3750Da237f93B8E339c536989b8978a438";
      const celoOraclePrice = await this.rpc.call((provider) =>
        new ethers.Contract(this.priceOracleAddress, [
          "function getAssetPrice(address asset) view returns (uint256)",
        ], provider).getAssetPrice(celoAddress)
      ) as bigint;
      if (celoOraclePrice <= 0n) {
        throw new Error("Moola oracle returned an invalid CELO base unit");
      }

      const results: NormalizedData[] = [];

      for (const symbol of matchingSymbols) {
        const token = celoTokens.get(symbol);
        if (!token?.address.mainnet) continue;
        const assetAddress = token.address.mainnet;
        let assetCeloUnits: bigint;
        try {
          assetCeloUnits = await this.rpc.call((provider) =>
            new ethers.Contract(this.priceOracleAddress, [
              "function getAssetPrice(address asset) view returns (uint256)",
            ], provider).getAssetPrice(assetAddress)
          ) as bigint;
        } catch (error) {
          console.warn(`[moola] Skipping unavailable oracle asset ${symbol}:`,
            error instanceof Error ? error.message : String(error));
          continue;
        }
        if (assetCeloUnits <= 0n) continue;

        const priceUsd = moolaOracleRatioToUsd(assetCeloUnits, celoOraclePrice, celoUsd);
        results.push({
          id: `moola:${symbol}:${Date.now()}`,
          source: "moola",
          timestamp: new Date().toISOString(),
          dataType: "price",
          asset: { symbol: symbol.toUpperCase(), chain: "celo", address: assetAddress },
          value: priceUsd,
          metadata: {
            confidence: 0.88,
            priceSource: "moola-oracle",
            assetCeloUnits: assetCeloUnits.toString(),
            celoUsd,
          },
        });
      }

      this.setCache(cacheKey, results, 300); // Cache for 5 minutes

      return {
        success: results.length > 0,
        data: results,
        timestamp: new Date(),
        latencyMs: Date.now() - startTime,
      };
    } catch (error) {
      return {
        success: false,
        error: (error as Error).message,
        timestamp: new Date(),
        latencyMs: Date.now() - startTime,
      };
    }
  }

  private async readCeloUsd(): Promise<number> {
    return this.rpc.call(async (provider) => {
    const feed = new ethers.Contract(this.celoUsdFeedAddress, [
      "function decimals() view returns (uint8)",
      "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
    ], provider);
    if (this.celoUsdDecimals === null) {
      this.celoUsdDecimals = Number(await feed.decimals());
    }
    const [round] = await Promise.all([
      feed.latestRoundData(),
    ]) as [{ roundId: bigint; answer: bigint; startedAt: bigint; updatedAt: bigint; answeredInRound: bigint }];
    if (round.answeredInRound < round.roundId || round.answer <= 0n || round.updatedAt <= 0n) {
      throw new Error("Invalid or incomplete CELO/USD Chainlink round");
    }
    const ageSec = Math.floor(Date.now() / 1000) - Number(round.updatedAt);
    if (ageSec < -5 || ageSec > 28800 * 1.25) {
      throw new Error(`Stale CELO/USD Chainlink round (${ageSec}s)`);
    }
    const answer = Number(ethers.formatUnits(round.answer, this.celoUsdDecimals));
    if (!Number.isFinite(answer) || answer <= 0) {
      throw new Error("Invalid CELO/USD Chainlink answer");
    }
    return answer;
    });
  }

  /**
   * Convert ray format (1e27) to percentage
   * Ray is 10^27, so divide by 10^25 to get basis points (0.01%)
   */
  private rayToPercent(ray: string | bigint): number {
    try {
      const rayValue = BigInt(ray);
      const percent = Number(rayValue) / 1e25; // 10^25 = 0.01%
      return percent;
    } catch {
      return 0;
    }
  }
}
