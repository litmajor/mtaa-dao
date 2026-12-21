import { afterEach, describe, expect, it, vi } from "vitest";
import { CoinGeckoAdapter } from "./coingecko-adapter";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("CoinGeckoAdapter failure details", () => {
  it("uses explicit CoinGecko IDs for major symbols", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          binancecoin: { usd: 600 },
          litecoin: { usd: 80 },
          solana: { usd: 150 },
          ripple: { usd: 2 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new CoinGeckoAdapter({ name: "coingecko", maxRetries: 1 });
    const result = await adapter.fetch("price", { symbols: ["BNB", "LTC", "SOL", "XRP"] });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("ids=binancecoin,litecoin,solana,ripple"),
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
    expect(result.success).toBe(true);
    expect(result.data).toHaveLength(4);
  });

  it("maps AVAX, MATIC, OP, and ARB to their CoinGecko IDs", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          "avalanche-2": { usd: 25 },
          "matic-network": { usd: 0.5 },
          optimism: { usd: 2 },
          arbitrum: { usd: 1.5 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new CoinGeckoAdapter({ name: "coingecko", maxRetries: 1 });
    const result = await adapter.fetch("price", {
      symbols: ["AVAX", "MATIC", "OP", "ARB"],
    });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining(
        "ids=avalanche-2,matic-network,optimism,arbitrum"
      ),
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
    expect(result.success).toBe(true);
    expect(result.data).toHaveLength(4);
    if (!Array.isArray(result.data)) throw new Error("Expected an array of prices");
    expect(result.data.map((price) => price.asset.symbol)).toEqual([
      "AVAX",
      "MATIC",
      "OP",
      "ARB",
    ]);
  });

  it("reports when a successful response contains no requested prices", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
      new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } })
    ));

    const adapter = new CoinGeckoAdapter({ name: "coingecko", maxRetries: 1 });
    const result = await adapter.fetch("price", { symbols: ["BTC"] });

    expect(result.success).toBe(false);
    expect(result.error).toContain("CoinGecko returned no price data");
    expect(result.error).toContain("BTC");
  });

  it("preserves provider messages from non-Error rejections", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue({ message: "DNS lookup failed" }));
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const adapter = new CoinGeckoAdapter({ name: "coingecko", maxRetries: 1 });
    const result = await adapter.fetch("price", { symbols: ["BTC"] });

    expect(result.success).toBe(false);
    expect(result.error).toBe("DNS lookup failed");
  });

  it("paces concurrent requests across adapter instances", async () => {
    const requestTimes: number[] = [];
    const fetchMock = vi.fn().mockImplementation(async () => {
      requestTimes.push(Date.now());
      return new Response(
        JSON.stringify({ bitcoin: { usd: 1 }, ethereum: { usd: 2 } }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const first = new CoinGeckoAdapter({ name: "coingecko", maxRetries: 1 });
    const second = new CoinGeckoAdapter({ name: "coingecko", maxRetries: 1 });
    await Promise.all([
      first.fetch("price", { symbols: ["BTC"] }),
      second.fetch("price", { symbols: ["ETH"] }),
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(requestTimes[1] - requestTimes[0]).toBeGreaterThanOrEqual(950);
  });

  it("applies Retry-After cooldown before releasing the shared request queue", async () => {
    const requestTimes: number[] = [];
    const fetchMock = vi.fn().mockImplementation(async () => {
      requestTimes.push(Date.now());
      if (fetchMock.mock.calls.length === 1) {
        return new Response("rate limited", {
          status: 429,
          statusText: "Too Many Requests",
          headers: { "Retry-After": "0.01" },
        });
      }
      return new Response(
        JSON.stringify({ bitcoin: { usd: 1 }, ethereum: { usd: 2 } }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const first = new CoinGeckoAdapter({ name: "coingecko", maxRetries: 2 });
    const second = new CoinGeckoAdapter({ name: "coingecko", maxRetries: 1 });
    await Promise.all([
      first.fetch("price", { symbols: ["BTC"] }),
      second.fetch("price", { symbols: ["ETH"] }),
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(requestTimes[2] - requestTimes[1]).toBeGreaterThanOrEqual(950);
  });

  it("sends a configured demo API key", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ bitcoin: { usd: 1 } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new CoinGeckoAdapter({
      name: "coingecko",
      apiKey: "test-demo-key",
      maxRetries: 1,
    });
    await adapter.fetch("price", { symbols: ["BTC"] });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        headers: { "x-cg-demo-api-key": "test-demo-key" },
      })
    );
  });
});
