export const KOTANI_RAMP_ASSET_PAIRS = [
  { assetId: 'celo-mainnet-cusd', chain: 'CELO', token: 'CUSD', decimals: 18 },
  { assetId: 'celo-mainnet-usdc', chain: 'CELO', token: 'USDC', decimals: 6 },
  { assetId: 'celo-mainnet-usdt', chain: 'CELO', token: 'USDT', decimals: 6 },
  { assetId: 'ethereum-mainnet-usdc', chain: 'ETHEREUM', token: 'USDC', decimals: 6 },
  { assetId: 'ethereum-mainnet-usdt', chain: 'ETHEREUM', token: 'USDT', decimals: 6 },
  { assetId: 'base-mainnet-usdc', chain: 'BASE', token: 'USDC', decimals: 6 },
] as const;

export type KotaniRampAssetPair = (typeof KOTANI_RAMP_ASSET_PAIRS)[number];

export function getKotaniRampAssetPair(chain: string, token: string): KotaniRampAssetPair | undefined {
  return KOTANI_RAMP_ASSET_PAIRS.find((asset) =>
    asset.chain === chain.toUpperCase() && asset.token === token.toUpperCase(),
  );
}

export function getKotaniRampAssetPairById(assetId: string): KotaniRampAssetPair | undefined {
  return KOTANI_RAMP_ASSET_PAIRS.find((asset) => asset.assetId === assetId);
}
