import { afterEach, describe, expect, it, vi } from "vitest";
import { BaseAdapter } from "./base-adapter";
import type { AdapterResponse, NormalizedData, BaseAdapterConfig } from "../types";

class TestAdapter extends BaseAdapter {
  constructor(config: BaseAdapterConfig) {
    super("test", config);
  }

  async fetch(): Promise<AdapterResponse<NormalizedData | NormalizedData[]>> {
    return { success: true, timestamp: new Date(), latencyMs: 0, data: [] };
  }

  request(): Promise<{ ok: boolean }> {
    return this.makeRequest<{ ok: boolean }>("https://example.test/data");
  }
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("BaseAdapter rate-limit retries", () => {
  it.each([
    ["delay seconds", () => "3"],
    ["HTTP date", () => new Date(Date.now() + 3000).toUTCString()],
  ])("honors Retry-After expressed as %s", async (_format, getRetryAfter) => {
    vi.useFakeTimers();
    const retryAfter = getRetryAfter();
    const expectedDelay = retryAfter === "3"
      ? 3000
      : Date.parse(retryAfter) - Date.now();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, {
        status: 429,
        headers: { "Retry-After": retryAfter },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }));
    vi.stubGlobal("fetch", fetchMock);

    const request = new TestAdapter({ name: "test", maxRetries: 2 }).request();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(expectedDelay - 1);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    await expect(request).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("preserves messages and stacks from non-Error rejections", async () => {
    const fetchMock = vi.fn().mockRejectedValue({
      name: "FetchError",
      message: "CoinGecko connection reset",
      stack: "FetchError: CoinGecko connection reset",
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await expect(
      new TestAdapter({ name: "test", maxRetries: 1 }).request()
    ).rejects.toMatchObject({
      name: "FetchError",
      message: "CoinGecko connection reset",
      stack: "FetchError: CoinGecko connection reset",
    });
  });
});
