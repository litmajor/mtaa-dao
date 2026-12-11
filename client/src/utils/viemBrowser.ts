import type { Address, PublicClient, WalletClient } from 'viem';

export interface BrowserSignerContext {
  publicClient: PublicClient;
  walletClient: WalletClient;
  accountAddress: Address;
}

/**
 * Create viem public + wallet clients backed by `window.ethereum`, verify chainId
 * when provided, and resolve the active signing address.
 */
export async function getBrowserSignerClient(expectedChainId?: number): Promise<BrowserSignerContext> {
  const ethereum = typeof window !== 'undefined' ? (window as any).ethereum : undefined;
  if (!ethereum) {
    throw new Error('Connect a supported wallet to submit on-chain transactions');
  }

  const { createPublicClient, createWalletClient, custom } = await import('viem');
  const transport = custom(ethereum);
  const publicClient = createPublicClient({ transport });
  const walletClient = createWalletClient({ transport });

  if (expectedChainId !== undefined) {
    const chainId = await publicClient.getChainId();
    if (Number(chainId) !== expectedChainId) {
      throw new Error(`Switch your wallet to chain ${expectedChainId} before continuing`);
    }
  }

  let addresses = await walletClient.getAddresses();
  if (!addresses.length) {
    addresses = await walletClient.requestAddresses();
  }
  const accountAddress = addresses[0];
  if (!accountAddress) {
    throw new Error('No wallet account is connected');
  }

  return { publicClient, walletClient, accountAddress };
}
