import { useMemo } from 'react';
import { useBalance, useReadContract } from 'wagmi';
import { erc20Abi, formatUnits } from 'viem';
import { currentNetwork } from '@/lib/blockchain';

interface TokenDescriptor {
  address: `0x${string}`;
  decimals: number;
}

const CELO_MAINNET_TOKENS: Record<string, TokenDescriptor> = {
  cUSD: { address: '0x765DE816845861e75A25fCA122bb6898B8B1282a', decimals: 18 },
  cEUR: { address: '0xD8763CBa276a3738E6DE85b4b3bF5FDed6D6CA73', decimals: 18 },
  cREAL: { address: '0xe8537a3d056DA446677B9E9d6c5dB704EaAb4787', decimals: 18 },
  USDC: { address: '0xcebA9300f2b948710d2653dD7B07f33A8B32118C', decimals: 6 },
  USDT: { address: '0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e', decimals: 6 },
};

const CELO_ALFAJORES_TOKENS: Record<string, TokenDescriptor> = {
  cUSD: { address: '0x874069Fa1Eb16D44d622F2e0Ca25eeA172369bC1', decimals: 18 },
  cEUR: { address: '0x10c1B6f768e13c624A4A23337f1a5bA5c9BE0E3f', decimals: 18 },
};

/**
 * Resolve a Celo ERC-20 token descriptor for the configured network.
 * Returns `undefined` for native `CELO` or unconfigured symbols.
 */
export function resolveCeloToken(symbolOrAddress?: string): TokenDescriptor | undefined {
  if (!symbolOrAddress || symbolOrAddress === 'CELO') return undefined;
  if (/^0x[a-fA-F0-9]{40}$/.test(symbolOrAddress)) {
    return { address: symbolOrAddress as `0x${string}`, decimals: 18 };
  }
  const map = Number(currentNetwork.id) === 42220 ? CELO_MAINNET_TOKENS : CELO_ALFAJORES_TOKENS;
  return map[symbolOrAddress];
}

export interface CeloAssetBalanceResult {
  formatted: string | undefined;
  value: bigint | undefined;
  decimals: number;
  isLoading: boolean;
  refetch: () => Promise<unknown>;
}

/**
 * Wagmi v2/v3 compatible hook reading either native CELO (`useBalance`)
 * or an ERC-20 token (`useReadContract` `balanceOf` + `decimals`) and
 * formatting the raw `bigint` with `viem`'s `formatUnits`.
 */
export function useCeloAssetBalance(
  address?: `0x${string}`,
  symbolOrAddress?: string,
): CeloAssetBalanceResult {
  const isNative = !symbolOrAddress || symbolOrAddress === 'CELO';
  const token = useMemo(
    () => (isNative ? undefined : resolveCeloToken(symbolOrAddress)),
    [isNative, symbolOrAddress],
  );

  const nativeQuery = useBalance({
    address,
    query: { enabled: Boolean(address && isNative) },
  });

  const tokenBalanceQuery = useReadContract({
    address: token?.address,
    abi: erc20Abi,
    functionName: 'balanceOf',
    args: address ? [address] : undefined,
    query: { enabled: Boolean(address && token?.address) },
  });

  const tokenDecimalsQuery = useReadContract({
    address: token?.address,
    abi: erc20Abi,
    functionName: 'decimals',
    query: { enabled: Boolean(address && token?.address) },
  });

  const decimals = isNative
    ? nativeQuery.data?.decimals ?? 18
    : Number(tokenDecimalsQuery.data ?? token?.decimals ?? 18);

  const value = isNative ? nativeQuery.data?.value : tokenBalanceQuery.data;

  const formatted = useMemo(() => {
    if (value === undefined) return undefined;
    return formatUnits(value, decimals);
  }, [value, decimals]);

  const refetch = async () => {
    if (isNative) return nativeQuery.refetch();
    return (tokenBalanceQuery as { refetch?: () => Promise<unknown> }).refetch?.();
  };

  return {
    formatted,
    value,
    decimals,
    isLoading: isNative ? nativeQuery.isLoading : tokenBalanceQuery.isLoading,
    refetch,
  };
}
