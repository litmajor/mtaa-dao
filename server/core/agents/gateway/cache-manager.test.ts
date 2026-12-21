import { describe, expect, it, vi } from "vitest";

const { getRedisInstanceAsync } = vi.hoisted(() => ({
  getRedisInstanceAsync: vi.fn(),
}));

vi.mock("../../../config/redisConnectionManager", () => ({
  getRedisInstanceAsync,
}));

import { CacheManager } from "./cache-manager";
import type { NormalizedData } from "./types";

describe("CacheManager error reporting", () => {
  it("reports cache-set errors and does not report failed batch writes as successful", async () => {
    const manager = new CacheManager({ enabled: false });
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    Object.defineProperty(manager, "client", {
      value: {
        setEx: vi.fn().mockRejectedValue(new Error("Redis is out of memory")),
      },
    });
    const data: NormalizedData = {
      id: "test-price",
      source: "test",
      timestamp: new Date().toISOString(),
      dataType: "price",
      asset: { symbol: "BTC", chain: "multi", address: "bitcoin" },
      value: 1,
      metadata: {},
    };

    const result = await manager.mset([{ key: "price:BTC", data }]);

    expect(result).toBe(false);
    expect(errorLog).toHaveBeenCalledWith(
      "Cache set error:",
      "Error: Redis is out of memory"
    );
    errorLog.mockRestore();
  });

  it.each([
    [{ code: "OOM" }, "Object: code=OOM"],
    [{}, "Object without readable error details"],
  ])("preserves non-Error Redis failures in logs", async (error, expected) => {
    const manager = new CacheManager({ enabled: false });
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    Object.defineProperty(manager, "client", {
      value: {
        setEx: vi.fn().mockRejectedValue(error),
      },
    });
    const data: NormalizedData = {
      id: "test-price",
      source: "test",
      timestamp: new Date().toISOString(),
      dataType: "price",
      asset: { symbol: "BTC", chain: "multi", address: "bitcoin" },
      value: 1,
      metadata: {},
    };

    await manager.set("price:BTC", data);

    expect(errorLog).toHaveBeenCalledWith("Cache set error:", expected);
    errorLog.mockRestore();
  });

  it("does not mutate global Redis memory settings during cache initialization", async () => {
    const redisClient = { configSet: vi.fn() };
    getRedisInstanceAsync.mockResolvedValue(redisClient);
    const manager = new CacheManager({ redisUrl: "redis://localhost:6379" });

    await manager.initialize();

    expect(getRedisInstanceAsync).toHaveBeenCalledOnce();
    expect(redisClient.configSet).not.toHaveBeenCalled();
  });
});
