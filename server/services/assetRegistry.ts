/**
 * Approved settlement assets (Celo). One treasury holds exactly one of these, chosen when the DAO is created.
 * Everything that turns a human amount into token units, or back, must take the decimals from here (or from the
 * token itself) rather than assume 18: Celo USDC and USDT have 6 decimals, the Mento dollar has 18.
 *
 * This list only limits what NEW treasuries may pick. It never changes an existing treasury, whose asset is
 * fixed in its contract.
 */
import { ethers } from 'ethers';

export interface SettlementAsset {
  /** Canonical symbol used in the app. */
  symbol: 'USDM' | 'USDC' | 'USDT';
  /** Names this asset has also gone by (the Mento dollar was cUSD). */
  aliases: string[];
  name: string;
  chainId: number;
  address: string;
  decimals: number;
  /** Whether the issuer's contract can freeze an address (shown to members choosing an asset). */
  issuerCanFreeze: boolean;
}

export const CELO_CHAIN_ID = 42220;

export const SETTLEMENT_ASSETS: readonly SettlementAsset[] = [
  { symbol: 'USDM', aliases: ['CUSD', 'USDM', 'MENTO DOLLAR', 'CELO DOLLAR'], name: 'Mento Dollar (formerly cUSD)', chainId: CELO_CHAIN_ID, address: ethers.getAddress('0x765DE816845861e75A25fCA122bb6898B8B1282a'), decimals: 18, issuerCanFreeze: false },
  { symbol: 'USDC', aliases: ['USDC', 'USD COIN'], name: 'USD Coin', chainId: CELO_CHAIN_ID, address: ethers.getAddress('0xcebA9300f2b948710d2653dD7B07f33A8B32118C'), decimals: 6, issuerCanFreeze: true },
  { symbol: 'USDT', aliases: ['USDT', 'TETHER'], name: 'Tether USD', chainId: CELO_CHAIN_ID, address: ethers.getAddress('0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e'), decimals: 6, issuerCanFreeze: true },
];

/** The asset a new DAO gets when none is chosen. */
export const DEFAULT_ASSET_SYMBOL: SettlementAsset['symbol'] = 'USDM';

export class AssetError extends Error {
  constructor(message: string, public code: string) {
    super(message);
    this.name = 'AssetError';
  }
}

export function findAssetBySymbol(symbol: string, chainId = CELO_CHAIN_ID): SettlementAsset | null {
  const s = String(symbol || '').trim().toUpperCase();
  return SETTLEMENT_ASSETS.find((a) => a.chainId === chainId && a.aliases.includes(s)) ?? null;
}

export function findAssetByAddress(address: string, chainId = CELO_CHAIN_ID): SettlementAsset | null {
  if (!ethers.isAddress(address)) return null;
  const a = ethers.getAddress(address);
  return SETTLEMENT_ASSETS.find((x) => x.chainId === chainId && x.address === a) ?? null;
}

/** The asset to use for a new treasury: the requested one, or the default. Unknown assets are refused. */
export function resolveNewTreasuryAsset(requested?: string | null, chainId = CELO_CHAIN_ID): SettlementAsset {
  const want = requested?.trim() ? requested : DEFAULT_ASSET_SYMBOL;
  const asset = findAssetBySymbol(want, chainId) ?? (ethers.isAddress(want) ? findAssetByAddress(want, chainId) : null);
  if (!asset) {
    throw new AssetError(`"${requested}" is not an approved treasury asset. Choose one of: ${SETTLEMENT_ASSETS.map((a) => a.symbol).join(', ')}.`, 'ASSET_NOT_APPROVED');
  }
  return asset;
}

/**
 * Decimals for a token read from the chain. If the token is in the registry the chain must agree with it;
 * a mismatch is refused rather than guessed.
 */
export function verifiedDecimals(address: string, onChainDecimals: number, chainId = CELO_CHAIN_ID): number {
  if (!Number.isInteger(onChainDecimals) || onChainDecimals < 0 || onChainDecimals > 36) {
    throw new AssetError(`Token ${address} reported unusable decimals (${onChainDecimals}).`, 'BAD_DECIMALS');
  }
  const known = findAssetByAddress(address, chainId);
  if (known && known.decimals !== onChainDecimals) {
    throw new AssetError(`Token ${address} reports ${onChainDecimals} decimals but the approved asset list says ${known.decimals}.`, 'DECIMALS_MISMATCH');
  }
  return onChainDecimals;
}

export function parseTokenAmount(amount: string | number, decimals: number): bigint {
  try {
    return ethers.parseUnits(String(amount), decimals);
  } catch {
    throw new AssetError(`Invalid amount "${amount}" for a token with ${decimals} decimals.`, 'BAD_AMOUNT');
  }
}

export function formatTokenAmount(units: bigint | string, decimals: number): string {
  return ethers.formatUnits(BigInt(units), decimals);
}

/** Display symbol for a token address, falling back to a neutral label. */
export function displaySymbol(address: string | null | undefined, chainId = CELO_CHAIN_ID): string {
  return (address && findAssetByAddress(address, chainId)?.symbol) || 'TOKEN';
}

/** Whether a currency label from the app names the asset a treasury holds (cUSD and USDm are the same asset). */
export function currencyMatchesAsset(currency: string, assetAddress: string, chainId = CELO_CHAIN_ID): boolean {
  const a = findAssetByAddress(assetAddress, chainId);
  const c = findAssetBySymbol(currency, chainId);
  return !!a && !!c && a.address === c.address;
}
