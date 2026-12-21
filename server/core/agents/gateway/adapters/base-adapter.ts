/**
 * Base Adapter Class
 * Abstract interface for all API adapters
 */

import type { AdapterResponse, NormalizedData, BaseAdapterConfig } from "../types";

function retryAfterMs(value: string | null, now: number): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;

  const retryAt = Date.parse(value);
  return Number.isNaN(retryAt) ? undefined : Math.max(0, retryAt - now);
}

export function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  if (typeof error === "string") return error;
  if (error && typeof error === "object" && "message" in error) {
    const message = error.message;
    if (message !== undefined && message !== null && String(message)) return String(message);
  }

  try {
    const serialized = JSON.stringify(error);
    if (serialized) return serialized;
  } catch {
    // Fall back to the value's string representation when it is not serializable.
  }
  return String(error);
}

function toError(error: unknown): Error {
  if (error instanceof Error) return error;
  const normalized = new Error(getErrorMessage(error));
  if (error && typeof error === "object") {
    if ("name" in error && typeof error.name === "string") normalized.name = error.name;
    if ("stack" in error && typeof error.stack === "string") normalized.stack = error.stack;
  }
  return normalized;
}

export abstract class BaseAdapter {
  protected name: string;
  protected config: BaseAdapterConfig;
  protected cache = new Map<string, { data: any; expiresAt: number }>();

  constructor(name: string, config: BaseAdapterConfig) {
    this.name = name;
    this.config = config;
  }

  /**
   * Get adapter name
   */
  getName(): string {
    return this.name;
  }

  supportsDataType(_dataType: string, _params?: unknown): boolean {
    return true;
  }

  /**
   * Lightweight logging helper for adapters.
   */
  protected log(message: string, ...args: unknown[]): void {
    console.log(`[${this.name}] ${message}`, ...args);
  }

  protected onRateLimited(_retryAfterMs: number): void {}

  /**
   * Fetch data from external API
   * @param dataType - Type of data to fetch (price, liquidity, apy, risk)
   * @param params - Request parameters
   */
  abstract fetch(
    dataType: string,
    params: any
  ): Promise<AdapterResponse<NormalizedData | NormalizedData[]>>;

  /**
   * Health check for adapter
   */
  async healthCheck(): Promise<boolean> {
    try {
      const response = await this.fetch("price", { symbols: ["BTC"] });
      return response.success;
    } catch (error) {
      console.error(`[${this.name}] Health check failed:`, error);
      return false;
    }
  }

  /**
   * Invalidate cache for specific data
   */
  invalidateCache(pattern?: any): void {
    if (!pattern) {
      this.cache.clear();
      console.log(`[${this.name}] Cache cleared`);
      return;
    }

    const keysToDelete: string[] = [];
    for (const [key] of this.cache) {
      if (JSON.stringify(pattern).includes(key)) {
        keysToDelete.push(key);
      }
    }

    keysToDelete.forEach((key) => this.cache.delete(key));
    console.log(`[${this.name}] Cache invalidated for ${keysToDelete.length} entries`);
  }

  /**
   * Get cached data
   */
  protected getCache(key: string): any | null {
    const entry = this.cache.get(key);
    if (!entry) return null;

    if (entry.expiresAt < Date.now()) {
      this.cache.delete(key);
      return null;
    }

    return entry.data;
  }

  /**
   * Set cached data
   */
  protected setCache(key: string, data: any, ttlSeconds: number): void {
    this.cache.set(key, {
      data,
      expiresAt: Date.now() + ttlSeconds * 1000,
    });
  }

  /**
   * Make HTTP request with retry logic
   */
  protected async makeRequest<T>(
    url: string,
    options?: RequestInit
  ): Promise<T> {
    let lastError: Error | null = null;
    const maxRetries = this.config.maxRetries || 3;
    const baseDelay = this.config.retryDelayMs || 1000;
    const timeoutMs = this.config.timeout || 5000;

    for (let attempt = 0; attempt < maxRetries; attempt++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      let delayBeforeRetry: number | undefined;
      let rateLimited = false;

      try {
        const response = await fetch(url, {
          ...options,
          signal: controller.signal,
        }) as Response;

        clearTimeout(timeout);

        if (!response.ok) {
          if (response.status === 429) {
            rateLimited = true;
            delayBeforeRetry = retryAfterMs(response.headers.get("Retry-After"), Date.now());
          }
          throw new Error(
            `HTTP ${response.status}: ${response.statusText}`
          );
        }

        return (await response.json()) as T;
      } catch (error) {
        clearTimeout(timeout);
        lastError = toError(error);

        const message = lastError.name === 'AbortError'
          ? `Request timeout after ${timeoutMs}ms`
          : lastError.message;

        console.warn(
          `[${this.name}] Request attempt ${attempt + 1}/${maxRetries} failed:`,
          message
        );

        const delay = delayBeforeRetry ?? baseDelay * Math.pow(2, attempt);
        if (rateLimited) {
          this.onRateLimited(delay);
        }

        if (attempt < maxRetries - 1) {
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
      }
    }

    throw lastError || new Error("Failed to make request");
  }
}
