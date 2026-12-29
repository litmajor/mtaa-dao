import { useState, useCallback, useEffect } from 'react';
import { useAccount, useChainId, useSwitchChain } from 'wagmi';
import { decodeEventLog, formatUnits, parseUnits } from 'viem';
import { authClient } from '@/utils/authClient';
import { getWalletClientInstance, publicClient as sharedPublicClient } from '@/lib/blockchain';
import { ERC20_ABI } from '@/contracts/savingsVaultAbi';
import { MAONO_VAULT_ERC4626_ABI, MAONO_VAULT_FACTORY_ABI } from '@/contracts/maonoVaultAbi';

export interface OnChainMaonoState {
  owner: string;
  asset: string;
  assetDecimals: number;
  shareDecimals: number;
  totalAssets: string;
  totalSupply: string;
  shareBalance: string;
  underlyingValue: string;
  sharePrice: string;
  maxDeposit: string;
  maxRedeem: string;
  paused: boolean;
  exitsOpen: boolean;
  vaultStatus: 'ACTIVE' | 'HIBERNATING' | 'CLOSED';
  monthlyUpkeepMtaa: string;
  upkeepDiscountPct: number;
  walletBalance: string;
  allowance: string;
}

export function useMaonoVault(params: {
  vaultId: string;
  contractAddress?: string | null;
  chainId?: number;
  assetDecimals?: number;
  onSyncComplete?: () => Promise<void> | void;
}) {
  const { vaultId, contractAddress, chainId: targetChainId, assetDecimals = 18, onSyncComplete } = params;
  const { address: walletAddress, isConnected } = useAccount();
  const activeChainId = useChainId();
  const { switchChainAsync } = useSwitchChain();
  const publicClient = sharedPublicClient as any;

  const [state, setState] = useState<OnChainMaonoState | null>(null);
  const [txPhase, setTxPhase] = useState<'idle' | 'switching_network' | 'approving' | 'submitting' | 'confirming' | 'syncing'>('idle');
  const [pendingTxHash, setPendingTxHash] = useState<string | null>(null);

  const ensureWallet = useCallback(async () => {
    if (!isConnected || !walletAddress) throw new Error('Connect your wallet first.');
    if (targetChainId && activeChainId !== targetChainId) {
      setTxPhase('switching_network');
      await switchChainAsync({ chainId: targetChainId });
    }
    const wc = await getWalletClientInstance();
    if (!wc) throw new Error('Browser wallet provider not available.');
    return wc as any;
  }, [isConnected, walletAddress, targetChainId, activeChainId, switchChainAsync]);

  const refreshOnChain = useCallback(async () => {
    if (!contractAddress || !/^0x[a-fA-F0-9]{40}$/.test(contractAddress) || !publicClient) {
      setState(null);
      return;
    }
    try {
      const addr = contractAddress as `0x${string}`;
      const holder = (walletAddress || '0x0000000000000000000000000000000000000000') as `0x${string}`;
      const [
        owner,
        asset,
        shareDecimalsRaw,
        totalAssetsWei,
        totalSupplyWei,
        shareBalWei,
        maxDepWei,
        maxRedeemWei,
        paused,
        exitsOpen,
        statusRaw,
        upkeepWei,
        discountPctRaw,
      ] = await Promise.all([
        publicClient.readContract({ address: addr, abi: MAONO_VAULT_ERC4626_ABI, functionName: 'owner' }),
        publicClient.readContract({ address: addr, abi: MAONO_VAULT_ERC4626_ABI, functionName: 'asset' }),
        publicClient.readContract({ address: addr, abi: MAONO_VAULT_ERC4626_ABI, functionName: 'decimals' }),
        publicClient.readContract({ address: addr, abi: MAONO_VAULT_ERC4626_ABI, functionName: 'totalAssets' }),
        publicClient.readContract({ address: addr, abi: MAONO_VAULT_ERC4626_ABI, functionName: 'totalSupply' }),
        publicClient.readContract({ address: addr, abi: MAONO_VAULT_ERC4626_ABI, functionName: 'balanceOf', args: [holder] }),
        publicClient.readContract({ address: addr, abi: MAONO_VAULT_ERC4626_ABI, functionName: 'maxDeposit', args: [holder] }),
        publicClient.readContract({ address: addr, abi: MAONO_VAULT_ERC4626_ABI, functionName: 'maxRedeem', args: [holder] }),
        publicClient.readContract({ address: addr, abi: MAONO_VAULT_ERC4626_ABI, functionName: 'paused' }),
        publicClient.readContract({ address: addr, abi: MAONO_VAULT_ERC4626_ABI, functionName: 'exitsOpen' }),
        publicClient.readContract({ address: addr, abi: MAONO_VAULT_ERC4626_ABI, functionName: 'getVaultStatus' }),
        publicClient.readContract({ address: addr, abi: MAONO_VAULT_ERC4626_ABI, functionName: 'getMonthlyUpkeepCost' }),
        publicClient.readContract({ address: addr, abi: MAONO_VAULT_ERC4626_ABI, functionName: 'getUpkeepDiscountPct' }),
      ]);

      const shareDecimals = Number(shareDecimalsRaw);
      const oneShareWei = 10n ** BigInt(shareDecimals);
      const [underlyingWei, sharePriceWei] = await Promise.all([
        BigInt(shareBalWei) > 0n
          ? publicClient.readContract({ address: addr, abi: MAONO_VAULT_ERC4626_ABI, functionName: 'convertToAssets', args: [BigInt(shareBalWei)] })
          : Promise.resolve(0n),
        publicClient.readContract({ address: addr, abi: MAONO_VAULT_ERC4626_ABI, functionName: 'convertToAssets', args: [oneShareWei] }),
      ]);

      let walletBalance = '0';
      let allowance = '0';
      if (walletAddress) {
        const [balWei, allowWei] = await Promise.all([
          publicClient.readContract({ address: asset as `0x${string}`, abi: ERC20_ABI, functionName: 'balanceOf', args: [walletAddress] }),
          publicClient.readContract({ address: asset as `0x${string}`, abi: ERC20_ABI, functionName: 'allowance', args: [walletAddress, addr] }),
        ]);
        walletBalance = formatUnits(BigInt(balWei), assetDecimals);
        allowance = formatUnits(BigInt(allowWei), assetDecimals);
      }

      const statusIdx = Number(statusRaw);
      setState({
        owner: String(owner),
        asset: String(asset),
        assetDecimals,
        shareDecimals,
        totalAssets: formatUnits(BigInt(totalAssetsWei), assetDecimals),
        totalSupply: formatUnits(BigInt(totalSupplyWei), shareDecimals),
        shareBalance: formatUnits(BigInt(shareBalWei), shareDecimals),
        underlyingValue: formatUnits(BigInt(underlyingWei), assetDecimals),
        sharePrice: formatUnits(BigInt(sharePriceWei), assetDecimals),
        maxDeposit: formatUnits(BigInt(maxDepWei), assetDecimals),
        maxRedeem: formatUnits(BigInt(maxRedeemWei), shareDecimals),
        paused: Boolean(paused),
        exitsOpen: Boolean(exitsOpen),
        vaultStatus: statusIdx === 1 ? 'HIBERNATING' : statusIdx === 2 ? 'CLOSED' : 'ACTIVE',
        monthlyUpkeepMtaa: formatUnits(BigInt(upkeepWei), 18),
        upkeepDiscountPct: Number(discountPctRaw),
        walletBalance,
        allowance,
      });
    } catch {
      // Leave previous state or null
    }
  }, [contractAddress, publicClient, walletAddress, assetDecimals]);

  useEffect(() => {
    void refreshOnChain();
  }, [refreshOnChain]);

  const previewDeposit = useCallback(
    async (assetsAmount: string): Promise<string> => {
      if (!contractAddress || !publicClient || !assetsAmount) return '0';
      const amtWei = parseUnits(assetsAmount, assetDecimals);
      if (amtWei <= 0n) return '0';
      const sharesWei = await publicClient.readContract({
        address: contractAddress as `0x${string}`,
        abi: MAONO_VAULT_ERC4626_ABI,
        functionName: 'previewDeposit',
        args: [amtWei],
      });
      return formatUnits(BigInt(sharesWei), state?.shareDecimals ?? assetDecimals + 3);
    },
    [contractAddress, publicClient, assetDecimals, state?.shareDecimals],
  );

  const previewRedeem = useCallback(
    async (sharesAmount: string): Promise<string> => {
      if (!contractAddress || !publicClient || !sharesAmount) return '0';
      const shareDec = state?.shareDecimals ?? assetDecimals + 3;
      const sharesWei = parseUnits(sharesAmount, shareDec);
      if (sharesWei <= 0n) return '0';
      const assetsWei = await publicClient.readContract({
        address: contractAddress as `0x${string}`,
        abi: MAONO_VAULT_ERC4626_ABI,
        functionName: 'previewRedeem',
        args: [sharesWei],
      });
      return formatUnits(BigInt(assetsWei), assetDecimals);
    },
    [contractAddress, publicClient, assetDecimals, state?.shareDecimals],
  );

  const deployMaonoAndConfirm = useCallback(
    async (params: {
      factoryAddress: string;
      assetAddress: string;
      name: string;
      symbol: string;
      vaultTypeIndex?: number;
    }) => {
      if (!publicClient || !walletAddress) throw new Error('Wallet and RPC client required.');
      const wc = await ensureWallet();
      try {
        setTxPhase('submitting');
        const txHash = await wc.writeContract({
          account: walletAddress,
          address: params.factoryAddress as `0x${string}`,
          abi: MAONO_VAULT_FACTORY_ABI,
          functionName: 'deployVault',
          args: [
            params.assetAddress as `0x${string}`,
            params.name,
            params.symbol,
            BigInt(params.vaultTypeIndex ?? 3),
          ],
        });
        setPendingTxHash(txHash);
        setTxPhase('confirming');
        const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
        if (receipt.status !== 'success') {
          await authClient.post(`/api/v1/wallets/vaults/${vaultId}/fail-deployment`, {
            reason: 'MaonoVault deployment reverted on-chain',
          });
          throw new Error('MaonoVault deployment reverted on-chain.');
        }

        let deployedAddress = '';
        for (const log of receipt.logs) {
          if (log.address.toLowerCase() !== params.factoryAddress.toLowerCase()) continue;
          try {
            const decoded = decodeEventLog({
              abi: MAONO_VAULT_FACTORY_ABI,
              data: log.data,
              topics: log.topics,
            });
            if (decoded.eventName === 'VaultDeployed') {
              deployedAddress = String((decoded.args as { vault: string }).vault);
              break;
            }
          } catch {
            // ignore non-matching logs
          }
        }
        if (!deployedAddress) throw new Error('VaultDeployed event not found in receipt.');

        setTxPhase('syncing');
        await authClient.post(`/api/v1/wallets/vaults/${vaultId}/confirm-deployment`, {
          contractAddress: deployedAddress,
          deploymentTxHash: txHash,
          factoryAddress: params.factoryAddress,
          chainId: targetChainId,
        });
        await refreshOnChain();
        await onSyncComplete?.();
        return { contractAddress: deployedAddress, txHash };
      } finally {
        setTxPhase('idle');
        setPendingTxHash(null);
      }
    },
    [publicClient, walletAddress, ensureWallet, vaultId, targetChainId, refreshOnChain, onSyncComplete],
  );

  const depositAssets = useCallback(
    async (assetsAmount: string) => {
      if (!contractAddress || !state || !publicClient || !walletAddress) throw new Error('Vault or wallet not ready');
      const amtWei = parseUnits(assetsAmount, state.assetDecimals);
      if (amtWei <= 0n) throw new Error('Amount must be greater than 0');
      if (amtWei > parseUnits(state.walletBalance, state.assetDecimals)) {
        throw new Error('Insufficient wallet token balance');
      }

      const wc = await ensureWallet();
      try {
        if (parseUnits(state.allowance, state.assetDecimals) < amtWei) {
          setTxPhase('approving');
          const appHash = await wc.writeContract({
            account: walletAddress,
            address: state.asset as `0x${string}`,
            abi: ERC20_ABI,
            functionName: 'approve',
            args: [contractAddress as `0x${string}`, amtWei],
          });
          await publicClient.waitForTransactionReceipt({ hash: appHash });
        }

        setTxPhase('submitting');
        const hash = await wc.writeContract({
          account: walletAddress,
          address: contractAddress as `0x${string}`,
          abi: MAONO_VAULT_ERC4626_ABI,
          functionName: 'deposit',
          args: [amtWei, walletAddress],
        });
        setPendingTxHash(hash);
        setTxPhase('confirming');
        const receipt = await publicClient.waitForTransactionReceipt({ hash });
        if (receipt.status !== 'success') throw new Error('Deposit reverted on-chain.');
        setTxPhase('syncing');
        await authClient.post(`/api/v1/wallets/vaults/${vaultId}/sync`, {});
        await refreshOnChain();
        await onSyncComplete?.();
        return hash;
      } finally {
        setTxPhase('idle');
        setPendingTxHash(null);
      }
    },
    [contractAddress, state, publicClient, walletAddress, ensureWallet, vaultId, refreshOnChain, onSyncComplete],
  );

  const redeemShares = useCallback(
    async (sharesAmount: string, recipient?: string) => {
      if (!contractAddress || !state || !publicClient || !walletAddress) throw new Error('Vault or wallet not ready');
      const sharesWei = parseUnits(sharesAmount, state.shareDecimals);
      if (sharesWei <= 0n) throw new Error('Share amount must be greater than 0');
      if (sharesWei > parseUnits(state.maxRedeem, state.shareDecimals)) {
        throw new Error('Requested shares exceed maxRedeem()');
      }
      const wc = await ensureWallet();
      try {
        setTxPhase('submitting');
        const hash = await wc.writeContract({
          account: walletAddress,
          address: contractAddress as `0x${string}`,
          abi: MAONO_VAULT_ERC4626_ABI,
          functionName: 'redeem',
          args: [sharesWei, (recipient || walletAddress) as `0x${string}`, walletAddress],
        });
        setPendingTxHash(hash);
        setTxPhase('confirming');
        const receipt = await publicClient.waitForTransactionReceipt({ hash });
        if (receipt.status !== 'success') throw new Error('Redemption reverted on-chain.');
        setTxPhase('syncing');
        await authClient.post(`/api/v1/wallets/vaults/${vaultId}/sync`, {});
        await refreshOnChain();
        await onSyncComplete?.();
        return hash;
      } finally {
        setTxPhase('idle');
        setPendingTxHash(null);
      }
    },
    [contractAddress, state, publicClient, walletAddress, ensureWallet, vaultId, refreshOnChain, onSyncComplete],
  );

  return {
    state,
    txPhase,
    pendingTxHash,
    walletAddress,
    isConnected,
    refreshOnChain,
    previewDeposit,
    previewRedeem,
    deployMaonoAndConfirm,
    depositAssets,
    redeemShares,
  };
}
