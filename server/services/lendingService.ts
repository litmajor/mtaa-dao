import { ethers } from 'ethers';
import { getMarkets as getAaveMarkets } from '../api/aaveDataService';
import { aaveAdapter } from './defiProtocols/aaveAdapter';
import { moolaAdapter } from './defiProtocols/moolaAdapter';
import { CHAIN_CONFIGS, SupportedChain } from '../../shared/chainRegistry';

export type LendingProtocolId = 'aave_v3' | 'moola' | 'morpho_blue' | 'euler_v2' | 'justlend';
export type LendingAction = 'supply' | 'withdraw' | 'borrow' | 'repay';

export interface LendingMarketItem {
  id: string;
  protocol: LendingProtocolId;
  protocolName: string;
  chain: string;
  chainId: number;
  asset: string;
  tokenAddress: string;
  vaultOrPoolAddress: string;
  decimals: number;
  supplyApyPct: number;
  borrowApyPct: number;
  utilizationPct: number;
  availableLiquidity: string;
  isActive: boolean;
}

const AAVE_POOL_BY_CHAIN: Record<string, { chainId: number; pool: string }> = {
  ethereum: { chainId: 1, pool: '0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2' },
  polygon: { chainId: 137, pool: '0x794a61358D6845594F94dc1DB02A252b5b4814aD' },
  arbitrum: { chainId: 42161, pool: '0x794a61358D6845594F94dc1DB02A252b5b4814aD' },
  base: { chainId: 8453, pool: '0xA238Dd80C259a72e81d7e4664a9801593F98d1c5' },
  optimism: { chainId: 10, pool: '0x794a61358D6845594F94dc1DB02A252b5b4814aD' },
};

const MOOLA_LENDING_POOL_CELO = '0x970b12522CA9b4054807a2c5B736149a5BE6f670';

// Curated MetaMorpho (Morpho Blue) & Euler V2 ERC-4626 vaults
const CURATED_VAULT_MARKETS: LendingMarketItem[] = [
  {
    id: 'morpho-base-usdc',
    protocol: 'morpho_blue',
    protocolName: 'Morpho Blue (Steakhouse USDC)',
    chain: 'base',
    chainId: 8453,
    asset: 'USDC',
    tokenAddress: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    vaultOrPoolAddress: '0xbeeF010f9cb27031ad51e3333f9aF9C6B1228183',
    decimals: 6,
    supplyApyPct: 6.8,
    borrowApyPct: 0,
    utilizationPct: 82,
    availableLiquidity: 'on-chain',
    isActive: true,
  },
  {
    id: 'morpho-eth-usdc',
    protocol: 'morpho_blue',
    protocolName: 'Morpho Blue (Steakhouse USDC)',
    chain: 'ethereum',
    chainId: 1,
    asset: 'USDC',
    tokenAddress: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
    vaultOrPoolAddress: '0xBEEF01735c132Ada46AA9aA4c54623cAA92A64CB',
    decimals: 6,
    supplyApyPct: 6.2,
    borrowApyPct: 0,
    utilizationPct: 79,
    availableLiquidity: 'on-chain',
    isActive: true,
  },
  {
    id: 'euler-base-usdc',
    protocol: 'euler_v2',
    protocolName: 'Euler V2 (Base USDC EVK)',
    chain: 'base',
    chainId: 8453,
    asset: 'USDC',
    tokenAddress: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    vaultOrPoolAddress: '0x0A1a3b5f2041F33522C4efc754a7D096f880eE16',
    decimals: 6,
    supplyApyPct: 7.1,
    borrowApyPct: 8.4,
    utilizationPct: 76,
    availableLiquidity: 'on-chain',
    isActive: true,
  },
  {
    id: 'moola-celo-cusd',
    protocol: 'moola',
    protocolName: 'Moola Market (Celo)',
    chain: 'celo',
    chainId: 42220,
    asset: 'cUSD',
    tokenAddress: '0x765DE816845861e75A25fCA122bb6898B8B1282a',
    vaultOrPoolAddress: MOOLA_LENDING_POOL_CELO,
    decimals: 18,
    supplyApyPct: 4.5,
    borrowApyPct: 6.9,
    utilizationPct: 64,
    availableLiquidity: 'on-chain',
    isActive: true,
  },
  {
    id: 'justlend-tron-usdt',
    protocol: 'justlend',
    protocolName: 'JustLend DAO (TRON USDT-TRC20)',
    chain: 'tron',
    chainId: 728126428,
    asset: 'USDT',
    tokenAddress: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
    vaultOrPoolAddress: 'TE2RzoSV3wFK99w6J9UnnZ4vLfXYoxvRwP', // jUSDT market
    decimals: 6,
    supplyApyPct: 5.8,
    borrowApyPct: 8.2,
    utilizationPct: 74,
    availableLiquidity: 'on-chain',
    isActive: true,
  },
];

const ERC20_IFACE = new ethers.Interface([
  'function approve(address spender, uint256 amount) returns (bool)',
]);

const AAVE_POOL_IFACE = new ethers.Interface([
  'function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)',
  'function withdraw(address asset, uint256 amount, address to) returns (uint256)',
  'function borrow(address asset, uint256 amount, uint256 interestRateMode, uint16 referralCode, address onBehalfOf)',
  'function repay(address asset, uint256 amount, uint256 interestRateMode, address onBehalfOf) returns (uint256)',
]);

const ERC4626_IFACE = new ethers.Interface([
  'function deposit(uint256 assets, address receiver) returns (uint256)',
  'function withdraw(uint256 assets, address receiver, address owner) returns (uint256)',
]);

export class LendingService {
  async listMarkets(filters?: { chain?: string; protocol?: string }): Promise<LendingMarketItem[]> {
    const chainFilter = filters?.chain?.toLowerCase();
    const protocolFilter = filters?.protocol?.toLowerCase();

    const results: LendingMarketItem[] = [...CURATED_VAULT_MARKETS];

    if (!protocolFilter || protocolFilter === 'aave_v3') {
      const aaveChains = chainFilter && AAVE_POOL_BY_CHAIN[chainFilter]
        ? [chainFilter]
        : Object.keys(AAVE_POOL_BY_CHAIN);

      await Promise.all(
        aaveChains.map(async (chain) => {
          try {
            const { markets } = await getAaveMarkets(chain);
            const cfg = AAVE_POOL_BY_CHAIN[chain];
            for (const m of markets) {
              results.push({
                id: `aave-${chain}-${m.asset.toLowerCase()}`,
                protocol: 'aave_v3',
                protocolName: `Aave V3 (${chain})`,
                chain,
                chainId: cfg.chainId,
                asset: m.asset,
                tokenAddress: m.tokenAddress,
                vaultOrPoolAddress: cfg.pool,
                decimals: m.decimals,
                supplyApyPct: Number(m.supplyRateApr.toFixed(2)),
                borrowApyPct: Number(m.borrowRateApr.toFixed(2)),
                utilizationPct: Number(m.utilizationRate.toFixed(2)),
                availableLiquidity: m.availableLiquidity,
                isActive: m.isActive && !m.isFrozen,
              });
            }
          } catch {
            // Skip unavailable chain cache
          }
        })
      );
    }

    return results.filter((item) => {
      if (chainFilter && chainFilter !== 'all' && item.chain !== chainFilter) return false;
      if (protocolFilter && protocolFilter !== 'all' && item.protocol !== protocolFilter) return false;
      return true;
    });
  }

  async getUserPositions(userAddress: string): Promise<{
    userAddress: string;
    aave: any[];
    moola: any;
    lowestHealthFactor: number | null;
  }> {
    const [aaveRes, moolaRes] = await Promise.allSettled([
      aaveAdapter.discoverPositions(userAddress),
      moolaAdapter.discoverPositions(userAddress),
    ]);

    const aave = aaveRes.status === 'fulfilled' ? aaveRes.value : [];
    const moola = moolaRes.status === 'fulfilled' ? moolaRes.value : null;

    const healthFactors: number[] = [];
    for (const pos of aave) {
      if (Number.isFinite(pos.healthFactor) && pos.healthFactor > 0) {
        healthFactors.push(pos.healthFactor);
      }
    }
    if (moola && Number.isFinite(moola.healthFactor) && moola.healthFactor > 0) {
      healthFactors.push(moola.healthFactor);
    }

    return {
      userAddress,
      aave,
      moola,
      lowestHealthFactor: healthFactors.length > 0 ? Math.min(...healthFactors) : null,
    };
  }

  prepareAction(params: {
    protocol: LendingProtocolId;
    chain: string;
    action: LendingAction;
    assetAddress: string;
    poolOrVaultAddress: string;
    amount: string;
    decimals: number;
    userAddress: string;
  }): {
    mode: 'non_custodial_prepare';
    protocol: LendingProtocolId;
    chain: string;
    chainId: number;
    transactions: Array<{ step: string; to: string; data: string; value: string; chainId: number }>;
  } {
    const chainKey = params.chain.toLowerCase();
    const chainId =
      AAVE_POOL_BY_CHAIN[chainKey]?.chainId ||
      (chainKey === 'celo' ? 42220 : chainKey === 'base' ? 8453 : chainKey === 'ethereum' ? 1 : 0);
    if (!chainId) {
      throw new Error(`Unsupported lending chain: ${params.chain}`);
    }

    const rawAmount = ethers.parseUnits(params.amount, params.decimals);
    const transactions: Array<{ step: string; to: string; data: string; value: string; chainId: number }> = [];

    if (params.action === 'supply' || params.action === 'repay') {
      transactions.push({
        step: 'approve',
        to: params.assetAddress,
        data: ERC20_IFACE.encodeFunctionData('approve', [params.poolOrVaultAddress, rawAmount]),
        value: '0',
        chainId,
      });
    }

    if (params.protocol === 'morpho_blue' || params.protocol === 'euler_v2') {
      if (params.action === 'borrow' || params.action === 'repay') {
        throw new Error(`${params.protocol} curated vault prepare supports supply/withdraw; use pool market for borrow`);
      }
      const data =
        params.action === 'supply'
          ? ERC4626_IFACE.encodeFunctionData('deposit', [rawAmount, params.userAddress])
          : ERC4626_IFACE.encodeFunctionData('withdraw', [rawAmount, params.userAddress, params.userAddress]);
      transactions.push({
        step: params.action,
        to: params.poolOrVaultAddress,
        data,
        value: '0',
        chainId,
      });
    } else {
      let data: string;
      if (params.action === 'supply') {
        data = AAVE_POOL_IFACE.encodeFunctionData('supply', [params.assetAddress, rawAmount, params.userAddress, 0]);
      } else if (params.action === 'withdraw') {
        data = AAVE_POOL_IFACE.encodeFunctionData('withdraw', [params.assetAddress, rawAmount, params.userAddress]);
      } else if (params.action === 'borrow') {
        data = AAVE_POOL_IFACE.encodeFunctionData('borrow', [params.assetAddress, rawAmount, 2, 0, params.userAddress]);
      } else {
        data = AAVE_POOL_IFACE.encodeFunctionData('repay', [params.assetAddress, rawAmount, 2, params.userAddress]);
      }
      transactions.push({
        step: params.action,
        to: params.poolOrVaultAddress,
        data,
        value: '0',
        chainId,
      });
    }

    return {
      mode: 'non_custodial_prepare',
      protocol: params.protocol,
      chain: chainKey,
      chainId,
      transactions,
    };
  }

  async confirmTransaction(chain: string, txHash: string): Promise<{
    txHash: string;
    chain: string;
    blockNumber: number;
    status: 'confirmed';
  }> {
    const cfg = CHAIN_CONFIGS[chain.toLowerCase() as SupportedChain];
    if (!cfg || cfg.architecture !== 'evm') {
      throw new Error(`No EVM RPC configured for chain ${chain}`);
    }
    const provider = new ethers.JsonRpcProvider(cfg.rpcUrl);
    const receipt = await provider.getTransactionReceipt(txHash);
    if (!receipt || receipt.status !== 1) {
      throw new Error('Lending transaction not confirmed or reverted');
    }
    return {
      txHash,
      chain: chain.toLowerCase(),
      blockNumber: receipt.blockNumber,
      status: 'confirmed',
    };
  }
}

export const lendingService = new LendingService();
