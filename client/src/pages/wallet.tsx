import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Plus, Send, ArrowUpRight, ArrowDownLeft, ArrowLeftRight, Wallet, TrendingUp, Shield, DollarSign, Users, Settings, Eye, EyeOff, Copy } from 'lucide-react';
import { Input } from '@/components/ui/input';
import TransferModal from '@/components/modals/TransferModal';


import Decimal from 'decimal.js';

// Import new components for wallet features
const TransactionHistory = React.lazy(() => import('../components/wallet/TransactionHistory'));
const AccountSelector = React.lazy(() => import('../components/wallet/AccountSelector'));
import { apiGet } from '@/lib/api';
const ExchangeRateWidget = React.lazy(() => import('../components/wallet/ExchangeRateWidget'));
const RecurringPaymentsManager = React.lazy(() => import('@/components/wallet/RecurringPaymentsManager'));
const GiftCardVoucher = React.lazy(() => import('@/components/wallet/GiftCardVoucher'));
import { useWallet } from '@/hooks/useWallet';
import { Money } from '@/components/ui/money';
import { ErrorState, StatusBadge } from '@/components/ui/fintech-states';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import Shell from '../components/ui/shell';
import PaymentRequestModal from '@/components/wallet/PaymentRequestModal';
import PhonePaymentModal from '@/components/wallet/PhonePaymentModal';
import SplitBillModal from '@/components/wallet/SplitBillModal';
import PaymentLinkModal from '@/components/wallet/PaymentLinkModal';
import StablecoinWalletPanel from '@/components/wallet/StablecoinWalletPanel';
import { WithdrawModal } from '@/components/WithdrawalModal';
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
const WalletBackupReminder = React.lazy(() => import('@/components/wallet/WalletBackupReminder'));
const BackupWalletModal = React.lazy(() => import('@/components/wallet/BackupWalletModal'));
const TokenSwapModal = React.lazy(() => import('@/components/wallet/TokenSwapModal'));
const StakingModal = React.lazy(() => import('@/components/wallet/StakingModal'));
const EscrowInitiator = React.lazy(() => import('@/components/wallet/EscrowInitiator'));
const P2PTransferPanel = React.lazy(() => import('@/components/wallet/P2PTransferPanel'));

// Capital state and surfaces
const CapitalLayer = React.lazy(() => import('../components/wallet/CapitalLayer'));
import { useWalletOperatingStore, parseDecimal } from '../stores/wallet-operating-store';
import type { Transaction, SelectedAccount } from '../../../shared/types/wallet';
import useWalletActions from '../hooks/useWalletActions';

export type WalletFundingMode = 'deposit' | 'withdraw';

export function getWalletFundingIntent(search: string): { mode: WalletFundingMode; tab: string } | null {
  const params = new URLSearchParams(search);
  const fund = params.get('fund');
  if (fund === 'deposit' || fund === 'receive') return { mode: 'deposit', tab: 'funding' };
  if (fund === 'withdraw') return { mode: 'withdraw', tab: 'funding' };
  if (fund === 'send' || fund === 'transfer') return { mode: 'deposit', tab: 'funding' };
  return null;
}

const EnhancedWalletPage = () => {
  const [searchParams] = useSearchParams();
  const [activeTab, setActiveTab] = useState("overview");
  const store = useWalletOperatingStore();
  const actions = useWalletActions();
  const { transactions, setVaults, setTransactions, selectedAccount, setSelectedAccount, selectedAccountId, setSelectedAccountId } = store
  const storeSetters = useRef({ setVaults, setTransactions });
  storeSetters.current = { setVaults, setTransactions };
  const [depositOpen, setDepositOpen] = useState(false);
  const [rampOpen, setRampOpen] = useState(false);
  const [rampMode, setRampMode] = useState<'deposit' | 'withdraw'>('deposit');
  const [paymentRequestOpen, setPaymentRequestOpen] = useState(false);
  const [balanceVisible, setBalanceVisible] = useState(true);
  // vaults and transactions are managed by the wallet operating store
  const [phonePaymentOpen, setPhonePaymentOpen] = useState(false);
  const [splitBillOpen, setSplitBillOpen] = useState(false);
  const [paymentLinkOpen, setPaymentLinkOpen] = useState(false);
  const [secureWithdrawalOpen, setSecureWithdrawalOpen] = useState(false);
  const [transferOpen, setTransferOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [refreshTrigger, setRefreshTrigger] = useState(0);
  const selectedCurrency = 'CELO';
  const [userKycStatus, setUserKycStatus] = useState<'verified' | 'pending' | 'not-started'>('not-started');

  // Use real wallet data instead of mock data
  const { address, isConnected, balance, connectMetaMask, connectValora, connectMiniPay, connectInternalWallet, isLoading, error, disconnect, refreshBalances } = useWallet();
  const user = { id: address || 'no-wallet' };
  const navigate = useNavigate();

  const [fetchLoading, setFetchLoading] = useState(false);
  const [walletDataError, setWalletDataError] = useState('');

  useEffect(() => {
    storeSetters.current.setVaults(isConnected && address
      ? [{
          id: address,
          currency: 'CELO',
          balance: typeof balance === 'string' && balance.trim() ? balance : undefined,
          type: 'personal',
        }]
      : []);
  }, [isConnected, address, balance]);

  useEffect(() => {
    let mounted = true;
    async function fetchTransactions() {
      if (!isConnected || !address) {
        storeSetters.current.setTransactions([]);
        return;
      }
      setFetchLoading(true);
      setWalletDataError('');
      try {
        const txData = await apiGet<Transaction[]>('/api/v1/wallets/transactions');
        if (mounted) storeSetters.current.setTransactions(txData);
      } catch (error) {
        console.error('Error fetching wallet transactions:', error);
        if (mounted) {
          storeSetters.current.setTransactions([]);
          setWalletDataError(error instanceof Error ? error.message : 'Unable to load wallet transactions.');
        }
      } finally {
        if (mounted) setFetchLoading(false);
      }
    }
    void fetchTransactions();
    return () => { mounted = false; };
  }, [isConnected, address, refreshTrigger]);
  
  useEffect(() => {
    let mounted = true;
    if (!isConnected) {
      setUserKycStatus('not-started');
      return () => { mounted = false; };
    }
    apiGet<{ kyc?: { status?: string } }>('/api/kyc/status')
      .then((result) => {
        if (!mounted) return;
        const status = result?.kyc?.status;
        setUserKycStatus(status === 'approved' ? 'verified' : status === 'pending' || status === 'under_review' ? 'pending' : 'not-started');
      })
      .catch((error) => {
        console.error('Failed to load KYC status:', error);
        if (mounted) setUserKycStatus('not-started');
      });
    return () => { mounted = false; };
  }, [isConnected]);

  const [sendTo, setSendTo] = useState('');
  const [sendAmount, setSendAmount] = useState('');
  const [actionLoading, setActionLoading] = useState(false);
  const [actionError, setActionError] = useState('');
  const [showBackupModal, setShowBackupModal] = useState(false);
  const [showStakingModal, setShowStakingModal] = useState(false);
  const [showSwapModal, setShowSwapModal] = useState(false);

  useEffect(() => {
    const intent = getWalletFundingIntent(searchParams.toString());
    if (intent?.mode === 'deposit' && ['deposit', 'receive'].includes(searchParams.get('fund') || '')) {
      setRampMode('deposit');
      setRampOpen(true);
      setActiveTab('funding');
    } else if (intent?.mode === 'withdraw') {
      setRampMode('withdraw');
      setRampOpen(true);
      setActiveTab('funding');
    } else if (searchParams.get('fund') === 'send' || searchParams.get('fund') === 'transfer') {
      setActiveTab('funding');
      setDepositOpen(true);
    }
  }, [searchParams]);

  type ApiTransaction = Transaction & { currency?: string; createdAt?: string | Date };
  const txsForCapital = transactions as ApiTransaction[];
  const thirtyDaysAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const netFlow30dDec = txsForCapital.reduce((sum, tx) => {
    const date = tx.createdAt ? new Date(tx.createdAt).getTime() : Number.NaN;
    const type = String(tx.type ?? '').toLowerCase();
    if (!Number.isFinite(date) || date < thirtyDaysAgo || tx.currency?.toUpperCase() !== 'CELO') return sum;
    if (type === 'deposit' || type === 'received' || type === 'contribution') return sum.plus(parseDecimal(tx.amount));
    if (type === 'withdrawal' || type === 'sent') return sum.minus(parseDecimal(tx.amount));
    return sum;
  }, new Decimal(0));
  const hasNetFlowData = txsForCapital.some((tx) => {
    const date = tx.createdAt ? new Date(tx.createdAt).getTime() : Number.NaN;
    const type = String(tx.type ?? '').toLowerCase();
    return Number.isFinite(date)
      && date >= thirtyDaysAgo
      && tx.currency?.toUpperCase() === 'CELO'
      && ['deposit', 'received', 'contribution', 'withdrawal', 'sent'].includes(type);
  });
  type RecentTx = { id: string; type: 'in' | 'swap' | 'out' | 'other'; label?: string; time?: string; amount: number; currency?: string };
  const recentTxs: RecentTx[] = txsForCapital.slice(0, 4).map((tx, i) => {
    const type = String(tx.type ?? '').toLowerCase();
    const txType = type === 'deposit' || type === 'received' || type === 'contribution'
      ? 'in' : type === 'withdrawal' || type === 'sent' ? 'out' : 'other';
    return {
      id: String(tx.id ?? `${type}-${i}-${tx.timestamp ?? ''}`),
      type: txType,
      label: tx.description ?? tx.memo ?? tx.type ?? 'Transfer',
      time: tx.createdAt ? new Date(tx.createdAt).toISOString() : tx.timestamp ? new Date(tx.timestamp).toISOString() : undefined,
      amount: Number(parseDecimal(tx.amount).toNumber()),
      currency: tx.currency ?? 'Unknown',
    };
  });

  // Handle send native
  const handleSendNative = useCallback(async () => {
    const normalizedAddress = sendTo.trim();
    const normalizedAmount = Number(sendAmount);

    if (!normalizedAddress || !/^0x[a-fA-F0-9]{40}$/i.test(normalizedAddress)) {
      setActionError('Enter a valid 0x wallet address.');
      return;
    }

    if (!Number.isFinite(normalizedAmount) || normalizedAmount <= 0) {
      setActionError('Enter an amount greater than 0.');
      return;
    }
    if (!window.confirm(`Send ${normalizedAmount} CELO to ${normalizedAddress}? This transfer cannot be reversed.`)) return;

    setActionLoading(true);
    setActionError('');
    try {
      const res = await actions.send({ toAddress: normalizedAddress, amount: normalizedAmount.toString(), currency: selectedCurrency });
      if (!res.success) throw new Error(res.error || 'Send failed');
      await refreshBalances();
      setRefreshTrigger((current) => current + 1);
      setSendAmount('');
      setSendTo('');
      setDepositOpen(false);
    } catch (err: unknown) {
      const msg = (err instanceof Error ? err.message : String(err));
      setActionError(msg);
    } finally {
      setActionLoading(false);
    }
  }, [actions, sendTo, sendAmount, refreshBalances]);

  const getTransactionIcon = (type: string) => {
    switch (type) {
      case "received":
        return <ArrowDownLeft className="w-5 h-5 text-emerald-500" />;
      case "sent":
        return <ArrowUpRight className="w-5 h-5 text-red-500" />;
      case "deposit":
        return <Plus className="w-5 h-5 text-blue-500" />;
      case "withdrawal":
        return <ArrowUpRight className="w-5 h-5 text-orange-500" />;
      default:
        return <DollarSign className="w-5 h-5 text-gray-500" />;
    }
  };

  const getTransactionColor = (type: string) => {
    switch (type) {
      case "received":
      case "deposit":
        return "text-emerald-500";
      case "sent":
      case "withdrawal":
        return "text-red-500";
      default:
        return "text-gray-900";
    }
  };

  // Use shared Button component (do not shadow import)

  // Loading state after connection
  if (isConnected && fetchLoading) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center px-4">
        <Card className="p-8 max-w-md text-center bg-slate-900/90 border-slate-800 text-white shadow-2xl">
          <Plus className="h-12 w-12 animate-spin mx-auto mb-4 text-orange-400" />
          <h3 className="text-xl font-bold mb-2 text-white">Loading Your Wallet</h3>
          <p className="text-slate-300">Fetching your balance and transactions...</p>
          <p className="text-sm text-slate-400 mt-2">Connected: {address?.slice(0, 6)}...{address?.slice(-4)}</p>
        </Card>
      </div>
    );
  }

  if (!isConnected) {
    return (
      <React.Suspense fallback={<div className="p-8 text-center text-slate-300">Loading wallet...</div>}>
        <Shell
          brand={
            <div className="flex items-center space-x-3">
              <div className="w-11 h-11 bg-gradient-to-br from-orange-500 to-amber-600 rounded-xl flex items-center justify-center shadow-lg shadow-orange-500/20">
                <Wallet className="w-6 h-6 text-white" />
              </div>
              <div>
                <h1 className="text-xl sm:text-2xl font-bold text-white">Mtaa Wallet</h1>
                <p className="text-slate-400 text-xs sm:text-sm">Multi-chain treasury, transfers & self-custody</p>
              </div>
            </div>
          }
        >
          <div className="min-h-[calc(100vh-5rem)] bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 flex items-center justify-center px-4 py-10">
            <div className="w-full max-w-2xl space-y-6">
              <Card className="bg-slate-900/90 border border-slate-800 p-8 shadow-2xl backdrop-blur-xl">
                <div className="flex flex-col items-center text-center">
                  <div className="mb-5 h-16 w-16 rounded-2xl bg-gradient-to-br from-orange-500 to-amber-600 flex items-center justify-center shadow-lg shadow-orange-500/25">
                    <Wallet className="h-8 w-8 text-white" />
                  </div>
                  <span className="px-3 py-1 rounded-full text-xs font-medium bg-orange-500/15 text-orange-300 border border-orange-500/30 mb-3">
                    MtaaDAO Non-Custodial &amp; Multi-Chain
                  </span>
                  <h2 className="text-3xl font-bold text-white mb-2">Connect or Create Your Wallet</h2>
                  <p className="text-slate-300 text-sm sm:text-base max-w-md mb-6">
                    Manage Celo, Base, Ethereum, Polygon &amp; Arbitrum assets, sign DAO treasury actions, or spin up a new Mtaa wallet in seconds.
                  </p>
                </div>

                {error && (
                  <div className="mb-5 rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-300 text-center">
                    {error}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-5">
                  <Button
                    onClick={() => void connectInternalWallet()}
                    disabled={isLoading}
                    className="sm:col-span-2 h-12 bg-gradient-to-r from-orange-500 to-amber-600 hover:from-orange-600 hover:to-amber-700 text-white font-semibold shadow-lg shadow-orange-500/20"
                  >
                    🔐 Use My Mtaa Wallet
                  </Button>

                  <Button
                    onClick={() => navigate('/wallet-setup')}
                    variant="outline"
                    className="sm:col-span-2 h-11 bg-slate-800/70 border-orange-500/40 text-orange-300 hover:bg-orange-500/10"
                  >
                    <Plus className="w-4 h-4 mr-2" />
                    Create or Import New Wallet
                  </Button>

                  <Button
                    onClick={connectMetaMask}
                    disabled={isLoading}
                    variant="outline"
                    className="h-11 bg-slate-800/80 border-slate-700 text-white hover:bg-slate-800 hover:border-orange-500/50"
                  >
                    {isLoading ? 'Connecting…' : 'Connect MetaMask / Browser'}
                  </Button>
                  <Button
                    variant="outline"
                    onClick={connectValora}
                    disabled={isLoading}
                    className="h-11 bg-slate-800/80 border-slate-700 text-white hover:bg-slate-800 hover:border-emerald-500/50"
                  >
                    Connect Valora (Celo)
                  </Button>
                  <Button
                    variant="outline"
                    onClick={connectMiniPay}
                    disabled={isLoading}
                    className="sm:col-span-2 h-11 bg-slate-800/80 border-slate-700 text-slate-200 hover:bg-slate-800 hover:border-emerald-500/50"
                  >
                    Connect Opera MiniPay
                  </Button>
                </div>

                <div className="grid grid-cols-3 gap-3 pt-4 border-t border-slate-800 text-center text-xs text-slate-400">
                  <div className="p-2 rounded-lg bg-slate-950/60">
                    <Shield className="w-4 h-4 text-emerald-400 mx-auto mb-1" />
                    Self-Custody Keys
                  </div>
                  <div className="p-2 rounded-lg bg-slate-950/60">
                    <TrendingUp className="w-4 h-4 text-orange-400 mx-auto mb-1" />
                    DeFi &amp; Lending Ready
                  </div>
                  <div className="p-2 rounded-lg bg-slate-950/60">
                    <Users className="w-4 h-4 text-amber-400 mx-auto mb-1" />
                    DAO Multisig Sync
                  </div>
                </div>
              </Card>
            </div>
          </div>
        </Shell>
      </React.Suspense>
    );
  }

  return (
    <React.Suspense fallback={<div className="p-8 text-center text-slate-300">Loading wallet...</div>}>
      <Shell
      brand={
        <div className="flex items-center space-x-3">
          <div className="w-11 h-11 bg-gradient-to-br from-orange-500 to-amber-600 rounded-xl flex items-center justify-center shadow-lg shadow-orange-500/20">
            <Wallet className="w-6 h-6 text-white" />
          </div>
          <div>
            <h1 className="text-xl sm:text-2xl font-bold text-white">Mtaa Wallet</h1>
            <p className="text-slate-400 text-xs sm:text-sm">Multi-chain digital asset management</p>
          </div>
        </div>
      }
      userActions={
        <div className="flex items-center gap-3">
          <Button onClick={() => navigate('/wallet-setup')} variant="outline" size="sm" className="border-slate-700 text-slate-200 hover:bg-slate-800">
            <Plus className="w-3.5 h-3.5 mr-1.5" /> New / Import
          </Button>
          {isConnected && (
            <Button onClick={disconnect} variant="outline" size="sm" className="border-red-500/40 text-red-400 hover:bg-red-500/10">Disconnect</Button>
          )}
        </div>
      }
    >
      <div className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 relative overflow-hidden">
      {/* Subtle background wash for calm surface */}
      <div className="absolute inset-0 bg-gradient-to-b from-transparent to-white/2 opacity-5" />

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 relative z-10">
        {/* Backup Reminder */}
        {isConnected && address && (
          <WalletBackupReminder userId={user?.id} walletAddress={address} />
        )}
        {walletDataError && (
          <div className="mb-5">
            <ErrorState
              title="Could not load wallet transactions"
              message={walletDataError}
              onRetry={() => setRefreshTrigger((current) => current + 1)}
            />
          </div>
        )}

        {/* Playbook: One number first + last updated + primary next actions */}
        {isConnected && address && (
          <Card className="mb-6 bg-slate-900/90 border-slate-800 p-6 shadow-xl">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div>
                <div className="flex items-center gap-2 mb-1.5">
                  <span className="text-xs uppercase tracking-wider text-slate-400 font-medium">Connected Account Balance</span>
                  {store.pendingCount > 0 && <StatusBadge status="pending" />}
                </div>
                <div className="flex items-center gap-3">
                  <Money
                    amount={typeof balance === 'string' && balance.trim() ? balance : null}
                    currency="CELO"
                    size="hero"
                    hidden={!balanceVisible}
                    className="text-white"
                  />
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setBalanceVisible((v) => !v)}
                    className="text-slate-400 hover:text-white hover:bg-slate-800"
                    aria-label={balanceVisible ? 'Hide balance' : 'Show balance'}
                  >
                    {balanceVisible ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </Button>
                </div>
                <p className="text-xs text-slate-400 mt-1.5">
                  Last updated {new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} •{' '}
                  <span className="font-mono text-slate-300">{address.slice(0, 6)}…{address.slice(-4)}</span>
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  onClick={() => setDepositOpen(true)}
                  className="bg-gradient-to-r from-orange-500 to-amber-600 hover:from-orange-600 hover:to-amber-700 text-white"
                >
                  <Send className="w-4 h-4 mr-1.5" /> Send
                </Button>
                <Button
                  variant="outline"
                  onClick={() => { setRampMode('deposit'); setRampOpen(true); }}
                  className="border-slate-700 text-slate-200 hover:bg-slate-800"
                >
                  <Plus className="w-4 h-4 mr-1.5" /> Deposit
                </Button>
                <Button
                  variant="outline"
                  onClick={() => { setRampMode('withdraw'); setRampOpen(true); }}
                  className="border-slate-700 text-slate-200 hover:bg-slate-800"
                >
                  <ArrowUpRight className="w-4 h-4 mr-1.5" /> Withdraw
                </Button>
                <Button
                  variant="outline"
                  onClick={() => setPaymentLinkOpen(true)}
                  className="border-slate-700 text-slate-200 hover:bg-slate-800"
                >
                  <ArrowDownLeft className="w-4 h-4 mr-1.5" /> Receive
                </Button>
                <Button
                  variant="outline"
                  onClick={() => navigate('/trading')}
                  className="border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/10"
                >
                  Open YUKI
                </Button>
              </div>
            </div>
          </Card>
        )}

        {/* Capital overview layer (replaced multiple surfaces with a single focused component) */}
        {isConnected && address && (
          <CapitalLayer
            address={address}
            total={store.total}
            currency="CELO"
            liquidity={store.liquidity}
            deployed={store.deployed}
            pending={store.pendingTotal || '0'}
            pendingCount={store.pendingCount}
            availableVaults={store.availableVaults}
            deployedVaults={store.deployedVaults}
            recentTxs={recentTxs}
            netFlow30d={netFlow30dDec.toNumber()}
            hasNetFlowData={hasNetFlowData}
            onSend={() => setDepositOpen(true)}
            onAddFunds={() => { setRampMode('deposit'); setRampOpen(true); }}
            onSwap={() => setShowSwapModal(true)}
            onViewAll={() => setActiveTab('activity')}
          />
        )}

        {/* Header with Settings Icon */}
        <div className="flex items-center justify-between gap-3 mb-5">
          <div className="min-w-0 text-sm text-slate-300">
            Connected: <span className="font-mono text-slate-200">{address?.slice(0, 6)}…{address?.slice(-4)}</span>
          </div>
          <div className="relative shrink-0">
              <Button 
                variant="outline" 
                size="sm"
                className="border-slate-700 text-slate-200 hover:bg-slate-800"
                onClick={() => setSettingsOpen(!settingsOpen)}
              >
                <Settings className="w-4 h-4" />
              </Button>
              {settingsOpen && (
                <div className="absolute right-0 mt-2 w-48 bg-slate-900 border-slate-800 text-slate-200 rounded-lg shadow-xl border z-50">
                  <div className="p-2 space-y-1">
                    <button
                      onClick={() => { setRefreshTrigger((current) => current + 1); setSettingsOpen(false); }}
                      className="w-full text-left px-3 py-2 text-sm hover:bg-slate-800 rounded flex items-center space-x-2"
                    >
                      <Plus className="w-4 h-4" />
                      <span>Refresh</span>
                    </button>
                    <button className="w-full text-left px-3 py-2 text-sm hover:bg-slate-800 rounded flex items-center space-x-2" onClick={() => setShowBackupModal(true)}>
                      <Plus className="w-4 h-4" />
                      <span>Backup Wallet</span>
                    </button>
                    <button className="w-full text-left px-3 py-2 text-sm hover:bg-gray-100 rounded flex items-center space-x-2"                     onClick={() => { setActiveTab('services'); setSettingsOpen(false); }}>
                      <ArrowUpRight className="w-4 h-4" />
                      <span>Recurring Payments</span>
                    </button>
                  </div>
                </div>
              )}
          </div>
        </div>

        {/* Trust Wallet Style Balance & Actions */}
        <div className="mb-8">
          {/* Main Balance Card */}
          <div className="bg-gradient-to-br from-blue-600 via-purple-600 to-pink-600 text-white p-4 sm:p-8 rounded-3xl relative overflow-hidden mb-6">
            <div className="absolute inset-0 bg-gradient-to-br from-white/10 to-transparent" />
            <div className="absolute top-0 right-0 w-32 h-32 bg-white/5 rounded-full blur-2xl" />
            <div className="absolute bottom-0 left-0 w-24 h-24 bg-white/5 rounded-full blur-2xl" />
            
            <div className="relative z-10">
              <div className="flex items-center justify-between mb-6">
                <div className="flex items-center space-x-3">
                  <p className="text-white/80 text-sm font-medium">Wallet Balance</p>
                  <button
                    onClick={() => setBalanceVisible(!balanceVisible)}
                    className="text-white/60 hover:text-white/80 transition-colors"
                    aria-label={balanceVisible ? 'Hide balance' : 'Show balance'}
                  >
                    {balanceVisible ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                <span className="text-sm text-white/80">CELO</span>
              </div>
              
              <div className="mb-8">
                <h2 className="text-3xl sm:text-5xl font-bold text-white mb-1 break-all">
                  {balanceVisible
                    ? (typeof balance === 'string' && balance.trim() ? `${balance} CELO` : 'Balance unavailable')
                    : '••••••'}
                </h2>
                <p className="text-white/70 text-sm">Native wallet balance · USD conversion not available</p>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <Button
                  className="bg-white/20 hover:bg-white/30 text-white border border-white/30 py-3 flex flex-col items-center justify-center"
                  onClick={() => setDepositOpen(true)}
                >
                  <Send className="w-5 h-5 mb-1" />
                  <span className="text-xs">Send</span>
                </Button>
                <Button 
                  className="bg-white/20 hover:bg-white/30 text-white border border-white/30 py-3 flex flex-col items-center justify-center"
                  onClick={() => { setRampMode('deposit'); setRampOpen(true); }}
                >
                  <Plus className="w-5 h-5 mb-1" />
                  <span className="text-xs">Deposit</span>
                </Button>
                <Button 
                  className="bg-white/20 hover:bg-white/30 text-white border border-white/30 py-3 flex flex-col items-center justify-center"
                  onClick={() => { setRampMode('withdraw'); setRampOpen(true); }}
                >
                  <ArrowUpRight className="w-5 h-5 mb-1" />
                  <span className="text-xs">Withdraw</span>
                </Button>
                <Button 
                  className="bg-white/20 hover:bg-white/30 text-white border border-white/30 py-3 flex flex-col items-center justify-center"
                  onClick={() => setPaymentLinkOpen(true)}
                >
                  <ArrowDownLeft className="w-5 h-5 mb-1" />
                  <span className="text-xs">Receive</span>
                </Button>
              </div>
            </div>
          </div>

        </div>

        {/* DeFi & Advanced Features Section */}
        <div className="mb-8">
          <h2 className="text-2xl font-bold text-gray-900 mb-6">Features & Services</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            {/* Swap Tokens */}
            <div className="bg-gray-50/80 dark:bg-gray-900/40 border border-gray-200 dark:border-gray-800 p-6 rounded-xl hover:shadow-md transition-colors cursor-pointer" onClick={() => setShowSwapModal(true)}>
              <div className="w-10 h-10 bg-gray-800/10 rounded-lg flex items-center justify-center mb-4">
                <ArrowUpRight className="w-5 h-5 text-gray-400" />
              </div>
              <h3 className="font-semibold text-gray-900 mb-1">Swap Tokens</h3>
              <p className="text-sm text-gray-500">Exchange between tokens instantly</p>
            </div>

            {/* Stake & Earn */}
            <div className="bg-gray-50/80 dark:bg-gray-900/40 border border-gray-200 dark:border-gray-800 p-6 rounded-xl hover:shadow-md transition-colors cursor-pointer" onClick={() => setShowStakingModal(true)}>
              <div className="w-10 h-10 bg-gray-800/10 rounded-lg flex items-center justify-center mb-4">
                <TrendingUp className="w-5 h-5 text-gray-400" />
              </div>
              <h3 className="font-semibold text-gray-900 mb-1">Stake & Earn</h3>
              <p className="text-sm text-gray-500">Earn rewards from your assets</p>
            </div>

            {/* Vaults */}
            <div className="bg-gray-50/80 dark:bg-gray-900/40 border border-gray-200 dark:border-gray-800 p-6 rounded-xl hover:shadow-md transition-colors cursor-pointer" onClick={() => navigate('/vault-dashboard')}>
              <div className="w-10 h-10 bg-gray-800/10 rounded-lg flex items-center justify-center mb-4">
                <Shield className="w-5 h-5 text-gray-400" />
              </div>
              <h3 className="font-semibold text-gray-900 mb-1">Vaults</h3>
              <p className="text-sm text-gray-500">Secure your savings with vaults</p>
            </div>

            {/* P2P Escrow */}
            <div className="bg-gray-50/80 dark:bg-gray-900/40 border border-gray-200 dark:border-gray-800 p-6 rounded-xl hover:shadow-md transition-colors cursor-pointer">
              <div className="w-10 h-10 bg-gray-800/10 rounded-lg flex items-center justify-center mb-4">
                <Send className="w-5 h-5 text-gray-400" />
              </div>
              <h3 className="font-semibold text-gray-900 mb-1">Peer Escrow</h3>
              {userKycStatus === 'verified' ? (
                <>
                  <p className="text-sm text-gray-500 mb-3">Safe transfers with escrow</p>
                  <EscrowInitiator walletBalance={balance} defaultCurrency="cUSD" />
                </>
              ) : (
                <p className="text-sm text-yellow-600">⚠️ KYC required to access</p>
              )}
            </div>
          </div>
        </div>

        {/* Social Payments Section */}
        <div className="mb-8">
          <h2 className="text-2xl font-bold text-gray-900 mb-6">Pay Your Way</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {/* Pay by Phone */}
            <button
              onClick={() => setPhonePaymentOpen(true)}
              className="bg-gray-50/80 dark:bg-gray-900/40 p-6 rounded-xl border border-gray-200 dark:border-gray-800 hover:shadow-md transition-colors text-left"
            >
              <div className="w-10 h-10 bg-blue-100 rounded-lg flex items-center justify-center mb-4">
                <Users className="w-5 h-5 text-blue-600" />
              </div>
              <h3 className="font-semibold text-gray-900 mb-1">Pay by Phone</h3>
              <p className="text-sm text-gray-500">Send money using phone number</p>
            </button>

            {/* Split Bill */}
            <button
              onClick={() => setSplitBillOpen(true)}
              className="bg-gray-50/80 dark:bg-gray-900/40 p-6 rounded-xl border border-gray-200 dark:border-gray-800 hover:shadow-md transition-colors text-left"
            >
              <div className="w-10 h-10 bg-green-100 rounded-lg flex items-center justify-center mb-4">
                <Users className="w-5 h-5 text-green-600" />
              </div>
              <h3 className="font-semibold text-gray-900 mb-1">Split Bill</h3>
              <p className="text-sm text-gray-500">Share expenses with friends</p>
            </button>

            {/* Request Payment */}
            <button
              onClick={() => setPaymentRequestOpen(true)}
              className="bg-gray-50/80 dark:bg-gray-900/40 p-6 rounded-xl border border-gray-200 dark:border-gray-800 hover:shadow-md transition-colors text-left"
            >
              <div className="w-10 h-10 bg-purple-100 rounded-lg flex items-center justify-center mb-4">
                <Plus className="w-5 h-5 text-purple-600" />
              </div>
              <h3 className="font-semibold text-gray-900 mb-1">Request Payment</h3>
              <p className="text-sm text-gray-500">Ask others to send you money</p>
            </button>
            <button
              onClick={() => setPaymentLinkOpen(true)}
              className="bg-gray-50/80 dark:bg-gray-900/40 p-6 rounded-xl border border-gray-200 dark:border-gray-800 hover:shadow-md transition-colors text-left"
            >
              <div className="w-10 h-10 bg-amber-100 rounded-lg flex items-center justify-center mb-4">
                <Copy className="w-5 h-5 text-amber-700" />
              </div>
              <h3 className="font-semibold text-gray-900 mb-1">Create Payment Link</h3>
              <p className="text-sm text-gray-500">Generate a shareable payment link</p>
            </button>
          </div>
        </div>

        {/* Exchange Rate Widget */}
        <div className="mb-8">
          <ExchangeRateWidget onConvert={(fromAmount, fromCurrency, toCurrency, toAmount) => {
            console.log(`Converting ${fromAmount} ${fromCurrency} to ${toAmount} ${toCurrency}`);
          }} />
        </div>

        {/* New Wallet Features Section */}
        <div className="space-y-6">

          <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
            <TabsList className="grid h-auto w-full grid-cols-2 sm:grid-cols-5">
              <TabsTrigger className="min-w-0 px-2 text-xs sm:text-sm" value="overview">Overview</TabsTrigger>
              <TabsTrigger className="min-w-0 px-2 text-xs sm:text-sm" value="accounts">Accounts</TabsTrigger>
              <TabsTrigger className="min-w-0 px-2 text-xs sm:text-sm" value="funding">Funding &amp; Transfers</TabsTrigger>
              <TabsTrigger className="min-w-0 px-2 text-xs sm:text-sm" value="activity">Activity</TabsTrigger>
              <TabsTrigger className="min-w-0 px-2 text-xs sm:text-sm" value="services">Financial Services</TabsTrigger>
            </TabsList>

            <TabsContent value="overview">
              <Card>
                <CardHeader>
                  <CardTitle>Wallet Overview</CardTitle>
                  <CardDescription>Personal account context, funding actions and recent activity.</CardDescription>
                </CardHeader>
                <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <Button onClick={() => { setRampMode('deposit'); setRampOpen(true); }}><Plus className="mr-2 h-4 w-4" />Deposit (M-Pesa / On-Ramp)</Button>
                  <Button variant="outline" onClick={() => { setRampMode('withdraw'); setRampOpen(true); }}><ArrowUpRight className="mr-2 h-4 w-4" />Withdraw (M-Pesa / Off-Ramp)</Button>
                  <Button variant="outline" onClick={() => setDepositOpen(true)}><Send className="mr-2 h-4 w-4" />Send On-Chain</Button>
                  <Button variant="outline" onClick={() => setPaymentLinkOpen(true)}><ArrowDownLeft className="mr-2 h-4 w-4" />Receive On-Chain</Button>
                  <Button variant="outline" onClick={() => setTransferOpen(true)}><ArrowLeftRight className="mr-2 h-4 w-4" />Subprofile Transfer</Button>
                  <Button variant="outline" onClick={() => setSecureWithdrawalOpen(true)}><Shield className="mr-2 h-4 w-4" />2FA/PIN Withdrawal</Button>
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="accounts">
              <Card>
                <CardHeader>
                  <CardTitle>Accounts</CardTitle>
                  <CardDescription>Select an account when the underlying wallet supports account-specific context.</CardDescription>
                </CardHeader>
                <CardContent>
                  <React.Suspense fallback={<p className="text-sm text-gray-500">Loading accounts...</p>}>
                    <AccountSelector
                      selectedAccountId={selectedAccountId}
                      onAccountSelect={(account) => {
                        setSelectedAccountId(account.id);
                        setSelectedAccount(account);
                      }}
                    />
                  </React.Suspense>
                  {selectedAccount ? (
                    <p className="mt-3 text-sm text-gray-500">
                      Selected: {selectedAccount.currency || 'Currency unavailable'} · {selectedAccount.type || 'Account type unavailable'}
                    </p>
                  ) : (
                    <p className="mt-3 text-sm text-gray-500">No account selected.</p>
                  )}
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="funding">
              <div className="space-y-4">
                <Card>
                  <CardHeader>
                    <CardTitle>Funding and transfers</CardTitle>
                    <CardDescription>Use the existing ramp or internal-transfer workflows.</CardDescription>
                  </CardHeader>
                  <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                    <Button onClick={() => { setRampMode('deposit'); setRampOpen(true); }}><Plus className="mr-2 h-4 w-4" />Deposit</Button>
                    <Button variant="outline" onClick={() => { setRampMode('withdraw'); setRampOpen(true); }}><ArrowUpRight className="mr-2 h-4 w-4" />Withdraw</Button>
                    <Button variant="outline" onClick={() => setDepositOpen(true)}><Send className="mr-2 h-4 w-4" />Send On-Chain</Button>
                    <Button variant="outline" onClick={() => setPaymentLinkOpen(true)}><ArrowDownLeft className="mr-2 h-4 w-4" />Receive On-Chain</Button>
                    <Button variant="outline" onClick={() => setTransferOpen(true)}><ArrowLeftRight className="mr-2 h-4 w-4" />Subprofile Transfer</Button>
                  </CardContent>
                </Card>
                <P2PTransferPanel />
              </div>
            </TabsContent>

            <TabsContent value="activity">
              <div className="space-y-4">
                <div className="flex justify-between items-center">
                  <h3 className="text-lg font-semibold text-foreground">Transaction History</h3>
                  <Button onClick={() => setDepositOpen(true)}>
                    <Send className="w-4 h-4 mr-2" />
                    Send On-Chain
                  </Button>
                </div>
                <TransactionHistory userId={user?.id} walletAddress={address} />
              </div>
            </TabsContent>

            <TabsContent value="services">
              <div className="space-y-4">
                <Card>
                  <CardHeader>
                    <CardTitle>Financial Services</CardTitle>
                    <CardDescription>Open implemented Wallet and settlement services.</CardDescription>
                  </CardHeader>
                  <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <Button variant="outline" onClick={() => setPaymentRequestOpen(true)}>Payment Requests</Button>
                    <Button variant="outline" onClick={() => setSplitBillOpen(true)}>Bill Split</Button>
                    <Button variant="outline" onClick={() => navigate('/wallet/recurring-payments')}>Recurring Payments</Button>
                    <Button variant="outline" onClick={() => navigate('/escrow')}>Escrow</Button>
                    <Button variant="outline" onClick={() => navigate('/vaults')}>Vaults &amp; Savings</Button>
                  </CardContent>
                </Card>
                <RecurringPaymentsManager />
                <GiftCardVoucher />
              </div>
            </TabsContent>
          </Tabs>
        </div>
      </div>

      <Dialog open={depositOpen} onOpenChange={setDepositOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Send CELO</DialogTitle>
            <DialogDescription>Send an on-chain internal or external CELO transfer. Review the recipient and amount before submitting.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <label htmlFor="send-address" className="sr-only">Recipient wallet address</label>
            <Input id="send-address" type="text" placeholder="Recipient 0x address" value={sendTo} onChange={e => setSendTo(e.target.value)} />
            <label htmlFor="send-amount" className="sr-only">Amount in CELO</label>
            <Input id="send-amount" type="number" min="0" step="any" placeholder="Amount (CELO)" value={sendAmount} onChange={e => setSendAmount(e.target.value)} />
            {actionError && <p role="alert" className="text-sm text-destructive">{actionError}</p>}
            <Button onClick={handleSendNative} className="w-full" disabled={actionLoading}>{actionLoading ? 'Sending...' : 'Review and send'}</Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={rampOpen} onOpenChange={setRampOpen}>
        <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{rampMode === 'deposit' ? 'Deposit to your wallet' : 'Withdraw from your wallet'}</DialogTitle>
            <DialogDescription>
              {rampMode === 'deposit'
                ? 'Initiate M-Pesa or direct on-chain deposit funding. Pending means provider processing, not spendable completion.'
                : 'Initiate the direct cUSD-to-M-Pesa off-ramp. Processing is not confirmed completion and may require provider reconciliation.'}
            </DialogDescription>
          </DialogHeader>
          <Tabs value={rampMode} onValueChange={(value) => setRampMode(value as 'deposit' | 'withdraw')}>
            <TabsList className="grid w-full grid-cols-2">
              <TabsTrigger value="deposit">Deposit</TabsTrigger>
              <TabsTrigger value="withdraw">Withdraw</TabsTrigger>
            </TabsList>
            <TabsContent value="deposit">
              <StablecoinWalletPanel mode="receive" />
            </TabsContent>
            <TabsContent value="withdraw">
              <StablecoinWalletPanel mode="send" />
            </TabsContent>
          </Tabs>
        </DialogContent>
      </Dialog>

      <WithdrawModal
        open={secureWithdrawalOpen}
        onClose={() => setSecureWithdrawalOpen(false)}
        userVaultId={address || ''}
        address={address || ''}
        vaults={store.vaults.map((vault) => ({
          id: vault.id,
          name: vault.currency,
          currency: vault.currency,
          type: vault.type,
          address,
        }))}
      />

      <TransferModal
        isOpen={transferOpen}
        onClose={() => setTransferOpen(false)}
        userAddress={address || ''}
      />

      {address && (
        <>
          <PaymentRequestModal
            isOpen={paymentRequestOpen}
            onClose={() => setPaymentRequestOpen(false)}
            userAddress={address}
          />
          <PhonePaymentModal
            isOpen={phonePaymentOpen}
            onClose={() => setPhonePaymentOpen(false)}
            userAddress={address}
          />
          <SplitBillModal
            isOpen={splitBillOpen}
            onClose={() => setSplitBillOpen(false)}
            userAddress={address}
          />
          <PaymentLinkModal
            isOpen={paymentLinkOpen}
            onClose={() => setPaymentLinkOpen(false)}
            userAddress={address}
          />
          <BackupWalletModal
            isOpen={showBackupModal}
            onClose={() => setShowBackupModal(false)}
            userAddress={address}
          />
          <TokenSwapModal
            isOpen={showSwapModal}
            onClose={() => setShowSwapModal(false)}
          />
          <StakingModal
            isOpen={showStakingModal}
            onClose={() => setShowStakingModal(false)}
          />
        </>
      )}
    </div>
    </Shell>
    </React.Suspense>
  );
};

export default EnhancedWalletPage;