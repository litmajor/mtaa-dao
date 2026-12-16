import { afterEach, describe, expect, it, vi } from "vitest";
import { CircuitBreaker } from "./circuit-breaker";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Gateway circuit-breaker half-open probes", () => {
  it("logs a successful recovery probe", () => {
    vi.useFakeTimers();
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const breaker = new CircuitBreaker("uniswap", {
      failureThreshold: 1,
      successThreshold: 1,
      timeout: 1000,
      halfOpenRequests: 1,
    });

    breaker.recordFailure(new Error("provider failure"));
    vi.advanceTimersByTime(1000);
    expect(breaker.canAttempt()).toBe(true);
    breaker.recordSuccess();

    expect(log).toHaveBeenCalledWith(
      "[CircuitBreaker] uniswap: half-open probe succeeded (1/1)"
    );
    expect(breaker.getState()).toBe("closed");
  });

  it("logs a failed recovery probe before reopening", () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const breaker = new CircuitBreaker("uniswap", {
      failureThreshold: 1,
      successThreshold: 1,
      timeout: 1000,
      halfOpenRequests: 1,
    });

    breaker.recordFailure(new Error("provider failure"));
    vi.advanceTimersByTime(1000);
    expect(breaker.canAttempt()).toBe(true);
    breaker.recordFailure(new Error("provider failure"));

    expect(warn).toHaveBeenCalledWith(
      "[CircuitBreaker] uniswap: half-open probe failed; reopening"
    );
    expect(breaker.getState()).toBe("open");
    breaker.reset();
  });
});
