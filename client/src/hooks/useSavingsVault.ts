import { useState, useCallback, useEffect } from 'react';
import { useAccount, useChainId, useSwitchChain } from 'wagmi';
import { decodeEventLog, formatUnits, parseUnits } from 'viem';
import { authClient } from '@/utils/authClient';
import { getWalletClientInstance, publicClient as sharedPublicClient } from '@/lib/blockchain';
import {
  ERC20_ABI,
  SAVINGS_VAULT_ABI,
  SAVINGS_VAULT_FACTORY_ABI,
} from '@/contracts/savingsVaultAbi';

export interface OnChainTranche {
  trancheId: number;
  principal: string;
  withdrawn: string;
  remaining: string;
  depositedAt: number;
  unlockAt: number;
  isMatured: boolean;
}

export interface OnChainSavingsState {
  owner: string;
  asset: string;
  decimals: number;
  withdrawalPolicy: number; // 0 FLEXIBLE, 1 VAULT_MATURITY, 2 DEPOSIT_MATURITY
  vaultMaturityAt: number;
  defaultLockDuration: number;
  allowDepositsAfterLock: boolean;
  isClosed: boolean;
  paused: boolean;
  activePrincipal: string;
  withdrawableAmount: string;
  emergencyWithdrawableAmount: string;
  totalPrincipalDeposited: string;
  totalPrincipalWithdrawn: string;
  walletBalance: string;
  allowance: string;
  tranches: OnChainTranche[];
  schedule: {
    cadence: number;
    targetAmount: string;
    startAt: number;
    intervalSeconds: number;
    recordedContributions: number;
  };
}

export function policySlugToEnum(policy: string): 0 | 1 | 2 {
  if (policy === 'vault_maturity') return 1;
  if (policy === 'deposit_maturity') return 2;
  return 0;
}

export function cadenceSlugToEnum(cadence: string): 0 | 1 | 2 | 3 | 4 | 5 {
  switch (cadence) {
    case 'one_time':
      return 1;
    case 'weekly':
      return 2;
    case 'monthly':
      return 3;
    case 'quarterly':
      return 4;
    case 'custom':
      return 5;
    default:
      return 0;
  }
}

export function normalizeWalletError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  const lower = msg.toLowerCase();
  if (lower.includes('user rejected') || lower.includes('user denied') || lower.includes('rejected the request')) {
    return 'Transaction was rejected in your wallet.';
  }
  if (lower.includes('insufficient funds')) {
    return 'Insufficient gas or token balance in your connected wallet.';
  }
  if (lower.includes('chain') && lower.includes('mismatch')) {
    return 'Please switch your wallet to the vault network before submitting.';
  }
  return msg;
}

export function useSavingsVault(params: {
  vaultId: string;
  contractAddress?: string | null;
  chainId?: number;
  onSyncComplete?: () => Promise<void> | void;
}) {
  const { vaultId, contractAddress, chainId: targetChainId, onSyncComplete } = params;
  const { address: walletAddress, isConnected } = useAccount();
  const activeChainId = useChainId();
  const { switchChainAsync } = useSwitchChain();
  const publicClient = sharedPublicClient as any;

  const [onChainState, setOnChainState] = useState<OnChainSavingsState | null>(null);
  const [loadingChain, setLoadingChain] = useState(false);
  const [chainError, setChainError] = useState<string | null>(null);
  const [txPhase, setTxPhase] = useState<'idle' | 'switching_network' | 'approving' | 'submitting' | 'confirming' | 'syncing'>('idle');
  const [pendingTxHash, setPendingTxHash] = useState<string | null>(null);

  const ensureNetwork = useCallback(async () => {
    if (!isConnected || !walletAddress) {
      throw new Error('Connect your wallet first.');
    }
    if (targetChainId && activeChainId !== targetChainId) {
      setTxPhase('switching_network');
      await switchChainAsync({ chainId: targetChainId });
    }
    const wc = await getWalletClientInstance();
    if (!wc) {
      throw new Error('Browser wallet provider not available.');
    }
    return wc as any;
  }, [isConnected, walletAddress, targetChainId, activeChainId, switchChainAsync]);

  const refreshOnChain = useCallback(async () => {
    if (!contractAddress || !/^0x[a-fA-F0-9]{40}$/.test(contractAddress) || !publicClient) {
      setOnChainState(null);
      return;
    }
    setLoadingChain(true);
    setChainError(null);
    try {
      const addr = contractAddress as `0x${string}`;
      const [
        owner,
        asset,
        decimalsRaw,
        policyRaw,
        maturityRaw,
        lockDurRaw,
        allowAfter,
        isClosed,
        paused,
        activeWei,
        withdrawableWei,
        emergencyWei,
        depositedWei,
        withdrawnWei,
        trancheCountRaw,
        schedRaw,
      ] = await Promise.all([
        publicClient.readContract({ address: addr, abi: SAVINGS_VAULT_ABI, functionName: 'owner' }),
        publicClient.readContract({ address: addr, abi: SAVINGS_VAULT_ABI, functionName: 'asset' }),
        publicClient.readContract({ address: addr, abi: SAVINGS_VAULT_ABI, functionName: 'assetDecimals' }),
        publicClient.readContract({ address: addr, abi: SAVINGS_VAULT_ABI, functionName: 'withdrawalPolicy' }),
        publicClient.readContract({ address: addr, abi: SAVINGS_VAULT_ABI, functionName: 'vaultMaturityAt' }),
        publicClient.readContract({ address: addr, abi: SAVINGS_VAULT_ABI, functionName: 'defaultLockDuration' }),
        publicClient.readContract({ address: addr, abi: SAVINGS_VAULT_ABI, functionName: 'allowDepositsAfterLock' }),
        publicClient.readContract({ address: addr, abi: SAVINGS_VAULT_ABI, functionName: 'isClosed' }),
        publicClient.readContract({ address: addr, abi: SAVINGS_VAULT_ABI, functionName: 'paused' }),
        publicClient.readContract({ address: addr, abi: SAVINGS_VAULT_ABI, functionName: 'activePrincipal' }),
        publicClient.readContract({ address: addr, abi: SAVINGS_VAULT_ABI, functionName: 'withdrawableAmount' }),
        publicClient.readContract({ address: addr, abi: SAVINGS_VAULT_ABI, functionName: 'emergencyWithdrawableAmount' }),
        publicClient.readContract({ address: addr, abi: SAVINGS_VAULT_ABI, functionName: 'totalPrincipalDeposited' }),
        publicClient.readContract({ address: addr, abi: SAVINGS_VAULT_ABI, functionName: 'totalPrincipalWithdrawn' }),
        publicClient.readContract({ address: addr, abi: SAVINGS_VAULT_ABI, functionName: 'trancheCount' }),
        publicClient.readContract({ address: addr, abi: SAVINGS_VAULT_ABI, functionName: 'schedule' }),
      ]);

      const decimals = Number(decimalsRaw);
      const count = Number(trancheCountRaw);
      const nowSec = Math.floor(Date.now() / 1000);

      const tranches: OnChainTranche[] = [];
      for (let i = 0; i < count; i++) {
        const t = await publicClient.readContract({
          address: addr,
          abi: SAVINGS_VAULT_ABI,
          functionName: 'getTranche',
          args: [BigInt(i)],
        });
        const tPrincipal = BigInt(t.principal);
        const tWithdrawn = BigInt(t.withdrawn);
        const rem = tPrincipal - tWithdrawn;
        tranches.push({
          trancheId: i,
          principal: formatUnits(tPrincipal, decimals),
          withdrawn: formatUnits(tWithdrawn, decimals),
          remaining: formatUnits(rem, decimals),
          depositedAt: Number(t.depositedAt),
          unlockAt: Number(t.unlockAt),
          isMatured: Number(policyRaw) === 2 ? nowSec >= Number(t.unlockAt) : Number(policyRaw) === 0 || nowSec >= Number(maturityRaw),
        });
      }

      let walletBalance = '0';
      let allowance = '0';
      if (walletAddress) {
        const [balWei, allowWei] = await Promise.all([
          publicClient.readContract({
            address: asset as `0x${string}`,
            abi: ERC20_ABI,
            functionName: 'balanceOf',
            args: [walletAddress],
          }),
          publicClient.readContract({
            address: asset as `0x${string}`,
            abi: ERC20_ABI,
            functionName: 'allowance',
            args: [walletAddress, addr],
          }),
        ]);
        walletBalance = formatUnits(BigInt(balWei), decimals);
        allowance = formatUnits(BigInt(allowWei), decimals);
      }

      setOnChainState({
        owner: String(owner),
        asset: String(asset),
        decimals,
        withdrawalPolicy: Number(policyRaw),
        vaultMaturityAt: Number(maturityRaw),
        defaultLockDuration: Number(lockDurRaw),
        allowDepositsAfterLock: Boolean(allowAfter),
        isClosed: Boolean(isClosed),
        paused: Boolean(paused),
        activePrincipal: formatUnits(BigInt(activeWei), decimals),
        withdrawableAmount: formatUnits(BigInt(withdrawableWei), decimals),
        emergencyWithdrawableAmount: formatUnits(BigInt(emergencyWei), decimals),
        totalPrincipalDeposited: formatUnits(BigInt(depositedWei), decimals),
        totalPrincipalWithdrawn: formatUnits(BigInt(withdrawnWei), decimals),
        walletBalance,
        allowance,
        tranches,
        schedule: {
          cadence: Number(schedRaw[0]),
          targetAmount: formatUnits(BigInt(schedRaw[1]), decimals),
          startAt: Number(schedRaw[2]),
          intervalSeconds: Number(schedRaw[3]),
          recordedContributions: Number(schedRaw[4]),
        },
      });
    } catch (err) {
      setChainError(err instanceof Error ? err.message : 'Unable to read on-chain vault state');
    } finally {
      setLoadingChain(false);
    }
  }, [contractAddress, publicClient, walletAddress]);

  useEffect(() => {
    void refreshOnChain();
  }, [refreshOnChain]);

  const deployCloneAndConfirm = useCallback(
    async (deploymentParams: {
      factoryAddress: string;
      deploymentRef: string;
      assetAddress: string;
      name: string;
      withdrawalPolicy: string;
      vaultMaturityAt: number;
      defaultLockDuration: number;
      allowDepositsAfterLock: boolean;
      cadence: string;
      targetContributionAmount: string;
      customIntervalSeconds: number;
      decimals?: number;
    }) => {
      if (!publicClient) {
        throw new Error('Wallet and RPC client are required to deploy.');
      }
      const walletClient = await ensureNetwork();
      setTxPhase('submitting');
      const targetAmtWei = parseUnits(
        deploymentParams.targetContributionAmount || '0',
        deploymentParams.decimals ?? 18,
      );

      const txHash = await walletClient.writeContract({
        account: walletAddress,
        address: deploymentParams.factoryAddress as `0x${string}`,
        abi: SAVINGS_VAULT_FACTORY_ABI,
        functionName: 'deploySavingsVault',
        args: [
          deploymentParams.deploymentRef as `0x${string}`,
          deploymentParams.assetAddress as `0x${string}`,
          deploymentParams.name,
          policySlugToEnum(deploymentParams.withdrawalPolicy),
          BigInt(deploymentParams.vaultMaturityAt || 0),
          BigInt(deploymentParams.defaultLockDuration || 0),
          deploymentParams.allowDepositsAfterLock,
          cadenceSlugToEnum(deploymentParams.cadence),
          targetAmtWei,
          deploymentParams.customIntervalSeconds || 0,
        ],
      });
      setPendingTxHash(txHash);
      setTxPhase('confirming');

      const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
      if (receipt.status !== 'success') {
        await authClient.post(`/api/v1/wallets/vaults/${vaultId}/fail-deployment`, {
          reason: 'Deployment transaction reverted on-chain',
        });
        throw new Error('Deployment transaction failed on-chain.');
      }

      let deployedVaultAddress = '';
      for (const log of receipt.logs) {
        if (log.address.toLowerCase() !== deploymentParams.factoryAddress.toLowerCase()) continue;
        try {
          const decoded = decodeEventLog({
            abi: SAVINGS_VAULT_FACTORY_ABI,
            data: log.data,
            topics: log.topics,
          });
          if (decoded.eventName === 'SavingsVaultDeployed') {
            deployedVaultAddress = String((decoded.args as { vault: string }).vault);
            break;
          }
        } catch {
          // ignore other logs
        }
      }

      if (!deployedVaultAddress) {
        deployedVaultAddress = String(
          await publicClient.readContract({
            address: deploymentParams.factoryAddress as `0x${string}`,
            abi: SAVINGS_VAULT_FACTORY_ABI,
            functionName: 'deploymentByRef',
            args: [deploymentParams.deploymentRef as `0x${string}`],
          }),
        );
      }

      setTxPhase('syncing');
      await authClient.post(`/api/v1/wallets/vaults/${vaultId}/confirm-deployment`, {
        contractAddress: deployedVaultAddress,
        deploymentTxHash: txHash,
        factoryAddress: deploymentParams.factoryAddress,
        deploymentRef: deploymentParams.deploymentRef,
        chainId: targetChainId,
      });
      setTxPhase('idle');
      setPendingTxHash(null);
      await onSyncComplete?.();
      return { contractAddress: deployedVaultAddress, txHash };
    },
    [publicClient, walletAddress, ensureNetwork, vaultId, targetChainId, onSyncComplete],
  );

  const runVaultTxAndSync = useCallback(
    async (fn: (wc: any) => Promise<`0x${string}`>) => {
      if (!publicClient) throw new Error('RPC client unavailable');
      try {
        const wc = await ensureNetwork();
        setTxPhase('submitting');
        const hash = await fn(wc);
        setPendingTxHash(hash);
        setTxPhase('confirming');
        const receipt = await publicClient.waitForTransactionReceipt({ hash });
        if (receipt.status !== 'success') {
          throw new Error('Transaction reverted on-chain.');
        }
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
    [publicClient, ensureNetwork, vaultId, refreshOnChain, onSyncComplete],
  );

  const deposit = useCallback(
    async (amount: string) => {
      if (!contractAddress || !onChainState || !publicClient || !walletAddress) {
        throw new Error('Vault or wallet not ready');
      }
      const amtWei = parseUnits(amount, onChainState.decimals);
      if (amtWei <= 0n) throw new Error('Deposit amount must be greater than 0');
      const balWei = parseUnits(onChainState.walletBalance, onChainState.decimals);
      if (amtWei > balWei) throw new Error('Insufficient wallet token balance');

      const wc = await ensureNetwork();
      const allowWei = parseUnits(onChainState.allowance, onChainState.decimals);
      if (allowWei < amtWei) {
        setTxPhase('approving');
        const approveHash = await wc.writeContract({
          account: walletAddress,
          address: onChainState.asset as `0x${string}`,
          abi: ERC20_ABI,
          functionName: 'approve',
          args: [contractAddress as `0x${string}`, amtWei],
        });
        await publicClient.waitForTransactionReceipt({ hash: approveHash });
      }

      return runVaultTxAndSync((activeWc) =>
        activeWc.writeContract({
          account: walletAddress,
          address: contractAddress as `0x${string}`,
          abi: SAVINGS_VAULT_ABI,
          functionName: 'deposit',
          args: [amtWei],
        }),
      );
    },
    [contractAddress, onChainState, publicClient, walletAddress, ensureNetwork, runVaultTxAndSync],
  );

  const withdraw = useCallback(
    async (amount: string, recipient: string) => {
      if (!contractAddress || !onChainState || !walletAddress) throw new Error('Vault or wallet not ready');
      const amtWei = parseUnits(amount, onChainState.decimals);
      return runVaultTxAndSync((wc) =>
        wc.writeContract({
          account: walletAddress,
          address: contractAddress as `0x${string}`,
          abi: SAVINGS_VAULT_ABI,
          functionName: 'withdraw',
          args: [amtWei, recipient as `0x${string}`],
        }),
      );
    },
    [contractAddress, onChainState, walletAddress, runVaultTxAndSync],
  );

  const withdrawTranche = useCallback(
    async (trancheId: number, amount: string, recipient: string) => {
      if (!contractAddress || !onChainState || !walletAddress) throw new Error('Vault or wallet not ready');
      const amtWei = parseUnits(amount, onChainState.decimals);
      return runVaultTxAndSync((wc) =>
        wc.writeContract({
          account: walletAddress,
          address: contractAddress as `0x${string}`,
          abi: SAVINGS_VAULT_ABI,
          functionName: 'withdrawTranche',
          args: [BigInt(trancheId), amtWei, recipient as `0x${string}`],
        }),
      );
    },
    [contractAddress, onChainState, walletAddress, runVaultTxAndSync],
  );

  const emergencyExit = useCallback(
    async (recipient: string) => {
      if (!contractAddress || !walletAddress) throw new Error('Vault or wallet not ready');
      return runVaultTxAndSync((wc) =>
        wc.writeContract({
          account: walletAddress,
          address: contractAddress as `0x${string}`,
          abi: SAVINGS_VAULT_ABI,
          functionName: 'emergencyExit',
          args: [recipient as `0x${string}`],
        }),
      );
    },
    [contractAddress, walletAddress, runVaultTxAndSync],
  );

  const extendMaturity = useCallback(
    async (newMaturityTimestampSec: number) => {
      if (!contractAddress || !walletAddress) throw new Error('Vault or wallet not ready');
      return runVaultTxAndSync((wc) =>
        wc.writeContract({
          account: walletAddress,
          address: contractAddress as `0x${string}`,
          abi: SAVINGS_VAULT_ABI,
          functionName: 'extendMaturity',
          args: [BigInt(newMaturityTimestampSec)],
        }),
      );
    },
    [contractAddress, walletAddress, runVaultTxAndSync],
  );

  const togglePause = useCallback(
    async (shouldPause: boolean) => {
      if (!contractAddress || !walletAddress) throw new Error('Vault or wallet not ready');
      return runVaultTxAndSync((wc) =>
        wc.writeContract({
          account: walletAddress,
          address: contractAddress as `0x${string}`,
          abi: SAVINGS_VAULT_ABI,
          functionName: shouldPause ? 'pause' : 'unpause',
          args: [],
        }),
      );
    },
    [contractAddress, walletAddress, runVaultTxAndSync],
  );

  return {
    onChainState,
    loadingChain,
    chainError,
    txPhase,
    pendingTxHash,
    walletAddress,
    isConnected,
    activeChainId,
    refreshOnChain,
    deployCloneAndConfirm,
    deposit,
    withdraw,
    withdrawTranche,
    emergencyExit,
    extendMaturity,
    togglePause,
  };
}
