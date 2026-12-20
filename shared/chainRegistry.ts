import { ethers } from 'ethers';

export enum SupportedChain {
  CELO = 'celo',
  CELO_ALFAJORES = 'celo-alfajores',
  ETHEREUM = 'ethereum',
  POLYGON = 'polygon',
  POLYGON_AMOY = 'polygon-amoy', // FIX: Upgraded from deprecated Mumbai testnet to Amoy
  BSC = 'bsc',
  BSC_TESTNET = 'bsc-testnet',
  OPTIMISM = 'optimism',
  ARBITRUM = 'arbitrum',
  BASE = 'base',
  BASE_SEPOLIA = 'base-sepolia',
  ROBINHOOD = 'robinhood',
  TRON = 'tron',
  TRON_SHASTA = 'tron-shasta',
  TON = 'ton',
  TON_TESTNET = 'ton-testnet',
  AVALANCHE = 'avalanche',
  SOLANA = 'solana',
  SOLANA_DEVNET = 'solana-devnet'
}

// FIX: Added distinct architecture types to protect execution loops
export type ChainArchitecture = 'evm' | 'tvm' | 'ton' | 'svm';

export interface ChainConfig {
  chainId: number;
  name: string;
  symbol: string;
  rpcUrl: string;
  blockExplorer: string;
  architecture: ChainArchitecture; // FIX: Strict type tag for safe dynamic dispatch routing
  nativeCurrency: {
    name: string;
    symbol: string;
    decimals: number;
  };
  bridgeContract?: string;
  vaultFactory?: string;
  governanceContract?: string;
  isTestnet: boolean;
}

export const CHAIN_CONFIGS: Record<SupportedChain, ChainConfig> = {
  [SupportedChain.CELO]: {
    chainId: 42220,
    name: 'Celo Mainnet',
    symbol: 'CELO',
    rpcUrl: 'https://forno.celo.org',
    blockExplorer: 'https://celoscan.io',
    architecture: 'evm',
    nativeCurrency: { name: 'CELO', symbol: 'CELO', decimals: 18 },
    isTestnet: false
  },
  [SupportedChain.CELO_ALFAJORES]: {
    chainId: 44787,
    name: 'Celo Alfajores Testnet',
    symbol: 'CELO',
    rpcUrl: 'https://alfajores-forno.celo-testnet.org',
    blockExplorer: 'https://alfajores.celoscan.io',
    architecture: 'evm',
    nativeCurrency: { name: 'CELO', symbol: 'CELO', decimals: 18 },
    isTestnet: true
  },
  [SupportedChain.ETHEREUM]: {
    chainId: 1,
    name: 'Ethereum Mainnet',
    symbol: 'ETH',
    rpcUrl: process.env.ETHEREUM_RPC_URL || 'https://eth.llamarpc.com',
    blockExplorer: 'https://etherscan.io',
    architecture: 'evm',
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    isTestnet: false
  },
  [SupportedChain.POLYGON]: {
    chainId: 137,
    name: 'Polygon Mainnet',
    symbol: 'MATIC',
    rpcUrl: process.env.POLYGON_RPC_URL || 'https://polygon-rpc.com',
    blockExplorer: 'https://polygonscan.com',
    architecture: 'evm',
    nativeCurrency: { name: 'MATIC', symbol: 'MATIC', decimals: 18 },
    isTestnet: false
  },
  [SupportedChain.POLYGON_AMOY]: {
    chainId: 80002, // FIX: Updated to correct Amoy network specification ID
    name: 'Polygon Amoy Testnet',
    symbol: 'MATIC',
    rpcUrl: process.env.POLYGON_AMOY_RPC_URL || 'https://rpc-amoy.polygon.gateway.fm',
    blockExplorer: 'https://amoy.polygonscan.com',
    architecture: 'evm',
    nativeCurrency: { name: 'MATIC', symbol: 'MATIC', decimals: 18 },
    isTestnet: true
  },
  [SupportedChain.BSC]: {
    chainId: 56,
    name: 'BNB Smart Chain Mainnet',
    symbol: 'BNB',
    rpcUrl: process.env.BSC_RPC_URL || 'https://bsc-dataseed.binance.org',
    blockExplorer: 'https://bscscan.com',
    architecture: 'evm',
    nativeCurrency: { name: 'BNB', symbol: 'BNB', decimals: 18 },
    isTestnet: false
  },
  [SupportedChain.BSC_TESTNET]: {
    chainId: 97,
    name: 'BSC Testnet',
    symbol: 'BNB',
    rpcUrl: process.env.BSC_TESTNET_RPC_URL || 'https://data-seed-prebsc-1-s1.binance.org:8545',
    blockExplorer: 'https://testnet.bscscan.com',
    architecture: 'evm',
    nativeCurrency: { name: 'BNB', symbol: 'BNB', decimals: 18 },
    isTestnet: true
  },
  [SupportedChain.OPTIMISM]: {
    chainId: 10,
    name: 'Optimism Mainnet',
    symbol: 'ETH',
    rpcUrl: process.env.OPTIMISM_RPC_URL || 'https://mainnet.optimism.io',
    blockExplorer: 'https://optimistic.etherscan.io',
    architecture: 'evm',
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    isTestnet: false
  },
  [SupportedChain.ARBITRUM]: {
    chainId: 42161,
    name: 'Arbitrum One',
    symbol: 'ETH',
    rpcUrl: process.env.ARBITRUM_RPC_URL || 'https://arb1.arbitrum.io/rpc',
    blockExplorer: 'https://arbiscan.io',
    architecture: 'evm',
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    isTestnet: false
  },
  [SupportedChain.BASE]: {
    chainId: 8453,
    name: 'Base Mainnet',
    symbol: 'ETH',
    rpcUrl: process.env.BASE_RPC_URL || 'https://mainnet.base.org',
    blockExplorer: 'https://basescan.org',
    architecture: 'evm',
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    isTestnet: false
  },
  [SupportedChain.BASE_SEPOLIA]: {
    chainId: 84532,
    name: 'Base Sepolia Testnet',
    symbol: 'ETH',
    rpcUrl: process.env.BASE_SEPOLIA_RPC_URL || 'https://sepolia.base.org',
    blockExplorer: 'https://sepolia.basescan.org',
    architecture: 'evm',
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    isTestnet: true
  },
  [SupportedChain.ROBINHOOD]: {
    chainId: Number(process.env.ROBINHOOD_CHAIN_ID || 46630),
    name: 'Robinhood Chain',
    symbol: 'ETH',
    rpcUrl: process.env.ROBINHOOD_RPC_URL || 'https://rpc.testnet.chain.robinhood.com',
    blockExplorer: process.env.ROBINHOOD_EXPLORER_URL || 'https://explorer.testnet.chain.robinhood.com',
    architecture: 'evm',
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    isTestnet: process.env.ROBINHOOD_IS_TESTNET !== 'false'
  },
  [SupportedChain.TRON]: {
    chainId: 728126428,
    name: 'TRON Mainnet',
    symbol: 'TRX',
    rpcUrl: process.env.TRON_RPC_URL || 'https://api.trongrid.io',
    blockExplorer: 'https://tronscan.org',
    architecture: 'tvm', // FIX: Explicitly separated from standard EVM routing configurations
    nativeCurrency: { name: 'Tronix', symbol: 'TRX', decimals: 6 },
    isTestnet: false
  },
  [SupportedChain.TRON_SHASTA]: {
    chainId: 2494104990,
    name: 'TRON Shasta Testnet',
    symbol: 'TRX',
    rpcUrl: process.env.TRON_SHASTA_RPC_URL || 'https://api.shasta.trongrid.io',
    blockExplorer: 'https://shasta.tronscan.org',
    architecture: 'tvm',
    nativeCurrency: { name: 'Tronix', symbol: 'TRX', decimals: 6 },
    isTestnet: true
  },
  [SupportedChain.TON]: {
    chainId: 0,
    name: 'TON Mainnet',
    symbol: 'TON',
    rpcUrl: process.env.TON_RPC_URL || 'https://toncenter.com/api/v2/jsonRPC',
    blockExplorer: 'https://tonscan.org',
    architecture: 'ton', // FIX: Declared dedicated architecture model
    nativeCurrency: { name: 'Toncoin', symbol: 'TON', decimals: 9 },
    isTestnet: false
  },
  [SupportedChain.TON_TESTNET]: {
    chainId: 1,
    name: 'TON Testnet',
    symbol: 'TON',
    rpcUrl: process.env.TON_TESTNET_RPC_URL || 'https://testnet.toncenter.com/api/v2/jsonRPC',
    blockExplorer: 'https://testnet.tonscan.org',
    architecture: 'ton',
    nativeCurrency: { name: 'Toncoin', symbol: 'TON', decimals: 9 },
    isTestnet: true
  }
  ,
  [SupportedChain.AVALANCHE]: {
    chainId: 43114,
    name: 'Avalanche C-Chain',
    symbol: 'AVAX',
    rpcUrl: process.env.AVALANCHE_RPC_URL || 'https://api.avax.network/ext/bc/C/rpc',
    blockExplorer: 'https://snowtrace.io',
    architecture: 'evm',
    nativeCurrency: { name: 'Avalanche', symbol: 'AVAX', decimals: 18 },
    isTestnet: false
  },
  [SupportedChain.SOLANA]: {
    chainId: 101,
    name: 'Solana Mainnet',
    symbol: 'SOL',
    rpcUrl: process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com',
    blockExplorer: 'https://solscan.io',
    architecture: 'svm',
    nativeCurrency: { name: 'Solana', symbol: 'SOL', decimals: 9 },
    isTestnet: false
  },
  [SupportedChain.SOLANA_DEVNET]: {
    chainId: 103,
    name: 'Solana Devnet',
    symbol: 'SOL',
    rpcUrl: process.env.SOLANA_DEVNET_RPC_URL || 'https://api.devnet.solana.com',
    blockExplorer: 'https://solscan.io?cluster=devnet',
    architecture: 'svm',
    nativeCurrency: { name: 'Solana', symbol: 'SOL', decimals: 9 },
    isTestnet: true
  }
};

export const PRIMARY_DEX_BY_CHAIN: Record<string, { dex: string; routerAddress?: string; aggregator?: string }> = {
  celo: { dex: 'uniswap_v3', routerAddress: '0x5615CDAb10dc425a742d643d949a7F474C01abc4', aggregator: 'mento_ubeswap' },
  base: { dex: 'aerodrome', routerAddress: '0xcF77a3Ba9A5CA399B7c97c74d54e5b1Beb874E43', aggregator: 'uniswap_v3' },
  ethereum: { dex: 'uniswap_v3', routerAddress: '0x68b3465833fb72B5A828cCEEA84B0BA97d6dDA48', aggregator: 'curve' },
  arbitrum: { dex: 'uniswap_v3', routerAddress: '0x68b3465833fb72B5A828cCEEA84B0BA97d6dDA48', aggregator: 'camelot' },
  optimism: { dex: 'velodrome', routerAddress: '0xa062aE8A9c5e11aaA026fc2670B0D65cCc8B2858', aggregator: 'uniswap_v3' },
  polygon: { dex: 'quickswap', routerAddress: '0xa5E0829CaCEd8fFFDD4De3c43696c57F7D7A678ff', aggregator: 'uniswap_v3' },
  bsc: { dex: 'pancakeswap_v3', routerAddress: '0x13f4EA83D0bd40E75C8222255bc855a974568Dd4' },
  avalanche: { dex: 'trader_joe', routerAddress: '0x60aE616a2155Ee3d9A68541Ba4544862310933d4' },
  robinhood: { dex: 'custom_dex', routerAddress: process.env.ROBINHOOD_DEX_ROUTER_ADDRESS },
  solana: { dex: 'jupiter_v6', aggregator: 'raydium_orca_meteora' },
  tron: { dex: 'sunswap_v3', routerAddress: 'TQAvWQpWAaN9sM8oQ3j6q9Q3j8Q7j5Q5Q5' },
};

export class ChainRegistry {
  private static evmProviders: Map<SupportedChain, ethers.JsonRpcProvider> = new Map();

  static getChainConfig(chain: SupportedChain): ChainConfig {
    return CHAIN_CONFIGS[chain];
  }

  /**
   * Safe EVM Provider Extractor.
   * FIX: Throws explicit compiler exceptions if invoked on Non-EVM network layers.
   */
  static getEVMProvider(chain: SupportedChain): ethers.JsonRpcProvider {
    const config = this.getChainConfig(chain);
    if (config.architecture !== 'evm') {
      throw new Error(`Execution error: Cannot instantiate ethers JSON-RPC wrapper for non-EVM protocol: ${chain}`);
    }

    if (!this.evmProviders.has(chain)) {
      this.evmProviders.set(chain, new ethers.JsonRpcProvider(config.rpcUrl));
    }
    return this.evmProviders.get(chain)!;
  }

  /**
   * Generic HttpClient parameters extractor for custom Non-EVM protocol clients (TronWeb/TonWeb)
   */
  static getGenericRpcUrl(chain: SupportedChain): string {
    return this.getChainConfig(chain).rpcUrl;
  }

  static getAllChains(): SupportedChain[] {
    return Object.values(SupportedChain);
  }

  static getMainnetChains(): SupportedChain[] {
    return this.getAllChains().filter(chain => !CHAIN_CONFIGS[chain].isTestnet);
  }

  static isTestnet(chain: SupportedChain): boolean {
    return CHAIN_CONFIGS[chain].isTestnet;
  }
}