import { useState, useEffect, useCallback, useRef } from 'react';
import {
  listWatchlists,
  createWatchlist as apiCreateWatchlist,
  deleteWatchlist as apiDeleteWatchlist,
  addWatchlistItem as apiAddWatchlistItem,
  removeWatchlistItem as apiRemoveWatchlistItem,
  updateWatchlistItemAlert as apiUpdateWatchlistItemAlert,
  getMarketPrices,
  type Watchlist,
  type WatchlistItem,
  type WatchlistItemParams,
  type WatchlistAlertMetric,
  type WatchlistAlertDirection,
} from '@/api/yukiApi';

// How often to re-poll live prices for symbol items currently on screen.
// NOTE: this goes through the REST endpoint (getMarketPrices), not the
// marketStream WebSocket -- see the evaluator's file header for why the
// WebSocket can't currently serve arbitrary multi-symbol subscriptions.
const PRICE_POLL_INTERVAL_MS = 15_000;

export interface WatchlistItemWithLiveValue extends WatchlistItem {
  liveValue: number | null;
  liveValueSource: 'live' | 'unavailable';
}

export interface WatchlistWithLiveValues extends Omit<Watchlist, 'items'> {
  items: WatchlistItemWithLiveValue[];
}

export function parseMarketPrices(data: { prices: Record<string, { price: number | null }> }): Map<string, number> {
  const prices = new Map<string, number>();
  for (const [symbol, entry] of Object.entries(data.prices)) {
    if (typeof entry.price === 'number' && Number.isFinite(entry.price) && entry.price > 0) {
      prices.set(symbol.toUpperCase(), entry.price);
    }
  }
  return prices;
}

export function useWatchlist() {
  const [watchlists, setWatchlists] = useState<Watchlist[]>([]);
  const [livePrices, setLivePrices] = useState<Map<string, number>>(new Map()); // keyed by ticker
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const pollHandleRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const refresh = useCallback(async () => {
    try {
      setError(null);
      const data = await listWatchlists();
      setWatchlists(data);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // Poll live prices for whatever symbol tickers are currently on any
  // watchlist. Re-derives the ticker list whenever watchlists change so a
  // newly-added symbol starts getting priced without a manual refresh.
  useEffect(() => {
    const tickers = new Set<string>();
    for (const wl of watchlists) {
      for (const item of wl.items) {
        if (item.item_type === 'symbol' && item.target_name) {
          tickers.add(item.target_name.toUpperCase());
        }
      }
    }

    if (tickers.size === 0) {
      setLivePrices(new Map());
      if (pollHandleRef.current) {
        clearInterval(pollHandleRef.current);
        pollHandleRef.current = null;
      }
      return;
    }

    let active = true;
    let inFlight = false;
    const fetchPrices = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const data = await getMarketPrices([...tickers]);
        if (!active) return;
        const next = parseMarketPrices(data);
        setLivePrices((previous) => {
          const merged = new Map(
            [...previous].filter(([symbol]) => tickers.has(symbol))
          );
          for (const [symbol, price] of next) merged.set(symbol, price);
          return merged;
        });
      } catch (err) {
        console.error('[useWatchlist] Failed to fetch live prices', err);
      } finally {
        inFlight = false;
      }
    };

    fetchPrices();
    pollHandleRef.current = setInterval(fetchPrices, PRICE_POLL_INTERVAL_MS);

    return () => {
      active = false;
      if (pollHandleRef.current) {
        clearInterval(pollHandleRef.current);
        pollHandleRef.current = null;
      }
    };
  }, [watchlists]);

  const createWatchlist = useCallback(async (name: string) => {
    const newList = await apiCreateWatchlist(name);
    setWatchlists((prev) => [...prev, newList]);
    return newList;
  }, []);

  const deleteWatchlist = useCallback(async (watchlistId: string) => {
    await apiDeleteWatchlist(watchlistId);
    setWatchlists((prev) => prev.filter((w) => w.id !== watchlistId));
  }, []);

  const addItem = useCallback(
    async (
      watchlistId: string,
      params: WatchlistItemParams
    ) => {
      const newItem = await apiAddWatchlistItem(watchlistId, params);
      setWatchlists((prev) =>
        prev.map((w) => (w.id === watchlistId ? { ...w, items: [newItem, ...w.items] } : w))
      );
      return newItem;
    },
    []
  );

  const removeItem = useCallback(async (watchlistId: string, itemId: string) => {
    await apiRemoveWatchlistItem(itemId);
    setWatchlists((prev) =>
      prev.map((w) => (w.id === watchlistId ? { ...w, items: w.items.filter((i) => i.id !== itemId) } : w))
    );
  }, []);

  const updateItemAlert = useCallback(
    async (
      watchlistId: string,
      itemId: string,
      params: {
        alertMetric: WatchlistAlertMetric | null;
        alertDirection?: WatchlistAlertDirection;
        alertThreshold?: number;
      }
    ) => {
      const updated = await apiUpdateWatchlistItemAlert(itemId, params);
      setWatchlists((prev) =>
        prev.map((w) =>
          w.id === watchlistId
            ? { ...w, items: w.items.map((i) => (i.id === itemId ? updated : i)) }
            : w
        )
      );
      return updated;
    },
    []
  );

  // Merge live prices into watchlist items for rendering. vault/pool/
  // investment_pool items get liveValue: null with source 'unavailable'
  // until a live APY/TVL source is wired -- see watchlistAlertEvaluator.ts
  // header for the same unresolved gap on the evaluator side.
  const watchlistsWithLiveValues: WatchlistWithLiveValues[] = watchlists.map((w) => ({
    ...w,
    items: w.items.map((item) => {
      const ticker = item.target_name?.toUpperCase();
      if (item.item_type === 'symbol' && ticker && livePrices.has(ticker)) {
        return { ...item, liveValue: livePrices.get(ticker)!, liveValueSource: 'live' as const };
      }
      return { ...item, liveValue: null, liveValueSource: 'unavailable' as const };
    }),
  }));

  return {
    watchlists: watchlistsWithLiveValues,
    loading,
    error,
    refresh,
    createWatchlist,
    deleteWatchlist,
    addItem,
    removeItem,
    updateItemAlert,
  };
}