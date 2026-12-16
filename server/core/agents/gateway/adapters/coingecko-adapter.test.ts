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
});
