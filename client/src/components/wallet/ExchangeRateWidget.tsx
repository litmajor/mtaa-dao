import { useState, useEffect, useMemo } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../ui/card';
import { Input } from '../ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import { Button } from '../ui/button';
import { ArrowUpDown, RefreshCw, Info } from 'lucide-react';
import { Badge } from '../ui/badge';
import { Skeleton } from '../ui/skeleton';
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip';
import { Alert, AlertDescription } from '../ui/alert';
import { useQuery } from '@tanstack/react-query';
import { formatUnits } from 'viem';
import { useAccount, useBalance } from 'wagmi';

interface OracleSourceMeta {
  rate: number | null;
  kind?: 'stable_peg' | 'fiat_per_usd' | 'usd_per_token';
  source?: string;
  confidence?: string;
  frozen?: boolean;
  asOf?: string;
}

interface NormalizedRatesPayload {
  /** Units of currency per 1 USD (e.g. KES: 130.5, CELO: 1 / priceUsd), or null when unpriced */
  unitsPerUsd: Record<string, number | null>;
  /** Original USD value per unit where applicable (display convenience for crypto) */
  metaByCode: Record<string, OracleSourceMeta>;
  timestamp?: string;
  cached?: boolean;
}

interface ExchangeRateWidgetProps {
  walletId?: string;
  onConvert?: (fromAmount: number, fromCurrency: string, toCurrency: string, toAmount: number) => void;
}

const SUPPORTED_CURRENCIES = [
  { code: 'cUSD', name: 'Celo Dollar', symbol: 'cUSD' },
  { code: 'USDC', name: 'USD Coin (Native)', symbol: 'USDC' },
  { code: 'USDT', name: 'Tether (Native)', symbol: 'USDT' },
  { code: 'DAI', name: 'DAI Stablecoin', symbol: 'DAI' },
  { code: 'USD', name: 'US Dollar', symbol: '$' },
  { code: 'KES', name: 'Kenyan Shilling', symbol: 'KSh' },
  { code: 'EUR', name: 'Euro', symbol: '€' },
  { code: 'GBP', name: 'British Pound', symbol: '£' },
  { code: 'ZAR', name: 'South African Rand', symbol: 'R' },
  { code: 'CELO', name: 'Celo', symbol: 'CELO' },
];

const USD_PEGGED_CODES = new Set(['USD', 'cUSD', 'CUSD', 'USDC', 'USDT', 'DAI', 'BUSD']);

function resolveUnitsPerUsd(
  rawRates: Record<string, number | null | { rate?: number }>,
  sources: Record<string, OracleSourceMeta>,
  code: string
): number | null {
  const sourceMeta = sources[code] ?? sources[code.toUpperCase()];
  if (USD_PEGGED_CODES.has(code)) {
    const raw = rawRates[code] ?? rawRates[code.toUpperCase()];
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
      return code === 'CUSD' || code === 'cUSD' ? 1.0 : raw;
    }
    if (raw && typeof raw === 'object' && typeof raw.rate === 'number' && raw.rate > 0) {
      return raw.rate;
    }
    return 1.0;
  }

  const candidate = rawRates[code] ?? rawRates[code.toUpperCase()];
  if (candidate === null || candidate === undefined) return null;
  const num =
    typeof candidate === 'number'
      ? candidate
      : typeof candidate === 'object' && typeof candidate.rate === 'number'
        ? candidate.rate
        : NaN;
  if (!Number.isFinite(num) || num <= 0) return null;

  // usd_per_token quotes (like CELO = $0.65 USD) invert to unitsPerUsd (1 / 0.65 CELO per $1)
  if (sourceMeta?.kind === 'usd_per_token' || code === 'CELO') {
    return 1 / num;
  }
  return num;
}

export default function ExchangeRateWidget({ walletId, onConvert }: ExchangeRateWidgetProps) {
  const [fromAmount, setFromAmount] = useState('1');
  const [fromCurrency, setFromCurrency] = useState('cUSD');
  const [toCurrency, setToCurrency] = useState('KES');
  const [toAmount, setToAmount] = useState('0');
  const [conversionUnavailableReason, setConversionUnavailableReason] = useState<string | null>(null);
  const [lastRefresh, setLastRefresh] = useState<Date>(new Date());
  const { address } = useAccount();
  const { data: balance } = useBalance({
    address: fromCurrency === 'CELO' ? address : undefined,
  });

  const { data: ratePayload, isLoading, error, refetch } = useQuery<NormalizedRatesPayload>({
    queryKey: ['exchange-rates', walletId ?? 'inflows'],
    queryFn: async () => {
      const endpoint = walletId
        ? `/api/v1/wallets/${encodeURIComponent(walletId)}/balance/exchange-rates`
        : '/api/v1/wallets/inflows/rates';
      const response = await fetch(endpoint, { credentials: 'include' });
      if (!response.ok) {
        throw new Error(`Failed to fetch rates (${response.status})`);
      }
      const payload = await response.json();
      const rawRates = (payload?.data?.rates ?? {}) as Record<string, number | null | { rate?: number }>;
      const rawSources = (payload?.data?.sources ?? {}) as Record<string, OracleSourceMeta>;

      const unitsPerUsd: Record<string, number | null> = {
        USD: 1.0,
        cUSD: resolveUnitsPerUsd(rawRates, rawSources, 'cUSD'),
        USDC: resolveUnitsPerUsd(rawRates, rawSources, 'USDC'),
        USDT: resolveUnitsPerUsd(rawRates, rawSources, 'USDT'),
        DAI: resolveUnitsPerUsd(rawRates, rawSources, 'DAI'),
        KES: resolveUnitsPerUsd(rawRates, rawSources, 'KES'),
        EUR: resolveUnitsPerUsd(rawRates, rawSources, 'EUR'),
        GBP: resolveUnitsPerUsd(rawRates, rawSources, 'GBP'),
        ZAR: resolveUnitsPerUsd(rawRates, rawSources, 'ZAR'),
        CELO: resolveUnitsPerUsd(rawRates, rawSources, 'CELO'),
      };

      const metaByCode: Record<string, OracleSourceMeta> = {};
      for (const code of Object.keys(unitsPerUsd)) {
        if (code === 'USD') continue;
        metaByCode[code] = rawSources[code] ?? {
          rate: typeof rawRates[code] === 'number' ? (rawRates[code] as number) : unitsPerUsd[code],
          source: unitsPerUsd[code] === null ? 'unavailable' : 'reference',
        };
      }

      setLastRefresh(new Date());
      return {
        unitsPerUsd,
        metaByCode,
        timestamp: payload?.data?.timestamp,
        cached: payload?.data?.cached,
      };
    },
    staleTime: 30000,
    retry: 2,
  });

  const unitsPerUsd = ratePayload?.unitsPerUsd ?? {};

  useEffect(() => {
    const amount = parseFloat(fromAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      setToAmount(amount === 0 ? '0' : '');
      setConversionUnavailableReason(null);
      return;
    }

    if (fromCurrency === toCurrency) {
      setToAmount(amount.toFixed(6).replace(/\.?0+$/, ''));
      setConversionUnavailableReason(null);
      return;
    }

    const fromRate = unitsPerUsd[fromCurrency];
    const toRate = unitsPerUsd[toCurrency];
    if (fromRate === null || fromRate === undefined || toRate === null || toRate === undefined) {
      setToAmount('');
      const missing = [
        fromRate == null ? fromCurrency : null,
        toRate == null ? toCurrency : null,
      ]
        .filter(Boolean)
        .join(' / ');
      setConversionUnavailableReason(
        `Live price unavailable for ${missing}. Conversion disabled until an oracle rate is provided.`
      );
      return;
    }

    const usdValue = amount / fromRate;
    const converted = usdValue * toRate;
    setConversionUnavailableReason(null);
    setToAmount(converted.toFixed(6).replace(/\.?0+$/, ''));
  }, [fromAmount, fromCurrency, toCurrency, unitsPerUsd]);

  const swapCurrencies = () => {
    setFromCurrency(toCurrency);
    setToCurrency(fromCurrency);
    if (toAmount) {
      setFromAmount(toAmount);
    }
  };

  const handleConvert = () => {
    if (onConvert && !conversionUnavailableReason && toAmount) {
      onConvert(
        parseFloat(fromAmount),
        fromCurrency,
        toCurrency,
        parseFloat(toAmount)
      );
    }
  };

  const formatCurrency = (amount: string, currency: string) => {
    const currencyData = SUPPORTED_CURRENCIES.find(c => c.code === currency);
    const symbol = currencyData?.symbol || currency;
    return `${symbol} ${amount}`;
  };

  const walletBalance = useMemo(
    () => balance ? formatUnits(balance.value, balance.decimals) : 'N/A',
    [balance]
  );

  if (error) return (
    <Alert variant="destructive">
      <AlertDescription>Error: {(error as Error).message}. <Button variant="link" onClick={() => refetch()}>Retry</Button></AlertDescription>
    </Alert>
  );

  return (
    <div className="space-y-4">
      {/* Converter */}
      <Card className="dark:bg-gray-800">
        <CardHeader>
          <div className="flex justify-between items-center">
            <div>
              <CardTitle className="flex items-center gap-2">
                <ArrowUpDown className="h-5 w-5" />
                Currency Converter
              </CardTitle>
              <CardDescription>
                Real-time rates (2025 Celo L2: ~$0.001/tx gas)
              </CardDescription>
            </div>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => refetch()}
                  disabled={isLoading}
                  aria-label="Refresh rates"
                >
                  <RefreshCw className={`h-4 w-4 ${isLoading ? 'animate-spin' : ''}`} />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Refresh</TooltipContent>
            </Tooltip>
          </div>
        </CardHeader>
        
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
            <div className="space-y-2">
              <label className="text-sm font-medium flex items-center gap-1">From <Tooltip><TooltipTrigger><Info className="h-3 w-3 text-gray-500" /></TooltipTrigger><TooltipContent>Wallet balance: {walletBalance} {fromCurrency}</TooltipContent></Tooltip></label>
              <div className="space-y-2">
                <Input
                  type="number"
                  step="0.000001"
                  placeholder="0.00"
                  value={fromAmount}
                  onChange={(e) => setFromAmount(e.target.value)}
                />
                <Select value={fromCurrency} onValueChange={setFromCurrency}>
                  <SelectTrigger aria-label="Select from currency">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {SUPPORTED_CURRENCIES.map((currency) => (
                      <SelectItem key={currency.code} value={currency.code}>
                        {currency.code} - {currency.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="flex justify-center">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={swapCurrencies}
                    className="rounded-full h-10 w-10 p-0"
                    aria-label="Swap currencies"
                  >
                    <ArrowUpDown className="h-4 w-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Swap</TooltipContent>
              </Tooltip>
            </div>

            <div className="space-y-2">
              <label className="text-sm font-medium">To</label>
              <div className="space-y-2">
                <Input
                  type="number"
                  step="0.000001"
                  value={toAmount}
                  readOnly
                  placeholder={conversionUnavailableReason ? 'Unavailable' : '0.00'}
                  className="bg-gray-50 dark:bg-gray-700 tabular-nums"
                />
                <Select value={toCurrency} onValueChange={setToCurrency}>
                  <SelectTrigger aria-label="Select to currency">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {SUPPORTED_CURRENCIES.map((currency) => (
                      <SelectItem key={currency.code} value={currency.code}>
                        {currency.code} - {currency.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          </div>

          {conversionUnavailableReason && (
            <Alert className="border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200">
              <AlertDescription>{conversionUnavailableReason}</AlertDescription>
            </Alert>
          )}

          {onConvert && (
            <Button
              className="w-full bg-[#FF7F3F] hover:bg-[#E56D2E] text-slate-950 font-semibold"
              onClick={handleConvert}
              disabled={!fromAmount || parseFloat(fromAmount) <= 0 || isLoading || Boolean(conversionUnavailableReason) || !toAmount}
            >
              Convert {formatCurrency(fromAmount, fromCurrency)} to {toCurrency}
            </Button>
          )}

          <div className="text-xs text-gray-500 dark:text-gray-400 text-center flex items-center justify-center gap-1 tabular-nums">
            Rates last updated: {lastRefresh.toLocaleTimeString()} <Tooltip><TooltipTrigger><Info className="h-3 w-3" /></TooltipTrigger><TooltipContent>Auto-refreshes every 30s</TooltipContent></Tooltip>
          </div>
        </CardContent>
      </Card>

      {/* Rates Grid */}
      <Card className="dark:bg-gray-800">
        <CardHeader>
          <CardTitle>Live Exchange Rates</CardTitle>
          <CardDescription>USD-quoted oracle &amp; market reference rates (unpriced assets marked explicitly)</CardDescription>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {[...Array(6)].map((_, i) => (
                <Skeleton key={i} className="h-20 w-full rounded" />
              ))}
            </div>
          ) : Object.keys(unitsPerUsd).length === 0 ? (
            <Alert><AlertDescription>No rates available. Try refreshing.</AlertDescription></Alert>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {Object.entries(unitsPerUsd)
                .filter(([code]) => code !== 'USD')
                .map(([code, rate]) => {
                  const meta = ratePayload?.metaByCode?.[code];
                  const isUsdPerToken = meta?.kind === 'usd_per_token';
                  const displayRate = isUsdPerToken ? meta?.rate ?? null : rate;
                  const sourceLabel = meta?.frozen
                    ? 'Frozen'
                    : meta?.source && meta.source !== 'unavailable'
                      ? meta.source
                      : rate !== null
                        ? 'Live'
                        : 'No Oracle';
                  return (
                    <div key={code} className="border rounded-lg p-3 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors dark:border-gray-700">
                      <div className="flex justify-between items-start gap-2">
                        <div>
                          <div className="font-medium text-sm">
                            {isUsdPerToken ? `${code} / USD` : `USD / ${code}`}
                          </div>
                          <div className="text-lg font-bold tabular-nums">
                            {displayRate !== null
                              ? `${isUsdPerToken ? '$' : ''}${displayRate.toFixed(code === 'KES' || code === 'ZAR' ? 2 : 4)}`
                              : 'Unpriced'}
                          </div>
                        </div>
                        <Badge variant={meta?.frozen ? 'destructive' : displayRate !== null ? 'secondary' : 'outline'}>
                          {sourceLabel}
                        </Badge>
                      </div>
                    </div>
                  );
                })}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}