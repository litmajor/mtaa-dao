import { createConfig } from 'wagmi';
import { http } from 'viem';
import { celo, celoAlfajores, mainnet, sepolia, arbitrum, polygon } from 'wagmi/chains';

export const wagmiConfig = createConfig({
  chains: [celo, celoAlfajores, mainnet, sepolia, arbitrum, polygon],
  transports: {
    [celo.id]: http('https://forno.celo.org'),
    [celoAlfajores.id]: http('https://alfajores-forno.celo-testnet.org'),
    [mainnet.id]: http(),
    [sepolia.id]: http(),
    [arbitrum.id]: http(),
    [polygon.id]: http(),
  },
});
