
import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';
import { Badge } from './ui/badge';
import { Alert, AlertDescription } from './ui/alert';
import { Wallet, Plus, Upload, Eye, EyeOff, Copy, Download, CheckCircle, Shield, TriangleAlert } from 'lucide-react';
import { useToast } from './ui/use-toast';
import SeedPhraseModal from './modals/SeedPhraseModal';
import { createAndBackupWallet, unlockWallet, restoreFromServerBackup } from '../utils/walletVault';
import { authClient } from '../utils/authClient';

interface WalletSetupProps {
  userId: string;
  onWalletCreated?: (walletData: any) => void;
}

interface Asset {
  currency: string;
  initialAmount: number;
  monthlyGoal: number;
}

export default function WalletSetup({ userId, onWalletCreated }: WalletSetupProps) {
  const navigate = useNavigate();
  const [loading, setLoading] = useState(false);
  const [showPrivateKey, setShowPrivateKey] = useState(false);
  const [privateKey, setPrivateKey] = useState('');
  const [backupPassword, setBackupPassword] = useState('');
  const [showBackupPassword, setShowBackupPassword] = useState(false);
  const [assets, setAssets] = useState<Asset[]>([{ currency: 'cUSD', initialAmount: 0, monthlyGoal: 0 }]);
  const [seedPhraseModal, setSeedPhraseModal] = useState({
    isOpen: false,
    seedPhrase: '',
    walletAddress: ''
  });
  const { toast } = useToast();
  type WalletSecurityState =
    | 'UNINITIALIZED'
    | 'GENERATING'
    | 'UNBACKED'
    | 'VIEWING_SECRET'
    | 'VERIFYING_BACKUP'
    | 'SECURE'
    | 'AT_RISK';
  const [walletSecurityState, setWalletSecurityState] = useState<WalletSecurityState>('UNINITIALIZED');
  const [restorePassphrase, setRestorePassphrase] = useState('');
  const [importMode, setImportMode] = useState<'backup' | 'mnemonic' | 'privateKey'>('backup');
  const [mnemonicPhrase, setMnemonicPhrase] = useState('');

  const supportedCurrencies = [
    { code: 'cUSD', name: 'Celo Dollar', symbol: '$' },
    { code: 'CELO', name: 'Celo', symbol: 'CELO' },
    { code: 'cEUR', name: 'Celo Euro', symbol: '€' },
    { code: 'KES', name: 'Kenyan Shilling', symbol: 'KSh' },
    { code: 'NGN', name: 'Nigerian Naira', symbol: '₦' },
    { code: 'GHS', name: 'Ghanaian Cedi', symbol: '₵' }
  ];

  const createNewWallet = async () => {
    setLoading(true);
    try {
      const password = backupPassword;
      if (!password || password.length < 12 || !/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/[0-9]/.test(password) || !/[^A-Za-z0-9]/.test(password)) {
        throw new Error('Backup password must be 12+ characters and include upper/lowercase letters, a number, and a symbol');
      }

      const wallet = await createAndBackupWallet(password, userId, {
        currency: assets[0]?.currency || 'USDC',
        walletType: 'personal',
      });

      setSeedPhraseModal({
        isOpen: true,
        seedPhrase: wallet.mnemonic,
        walletAddress: wallet.address,
      });
      setWalletSecurityState('SECURE');

      if (assets.length > 1) await initializeAssets(wallet.address);
      onWalletCreated?.({ success: true, data: { wallet } });
    } catch (error) {
      toast({
        title: "Error",
        description: error instanceof Error ? error.message : 'Failed to create wallet',
        variant: "destructive"
      });
    } finally {
      setLoading(false);
    }
  };

  const handleSeedPhraseConfirmed = () => {
    (async () => {
      setSeedPhraseModal({ ...seedPhraseModal, isOpen: false });
      try {
        toast({
          title: "Success!",
          description: "Your encrypted wallet backup is stored. Keep your backup password safe."
        });
        setWalletSecurityState('SECURE');
      } catch (e: any) {
        toast({
          title: "Network Error",
          description: e?.message || 'Failed to notify server of backup',
          variant: 'destructive'
        });
      }

      // Redirect to wallet dashboard after a short delay
      setTimeout(() => {
        navigate('/wallet');
      }, 1000);
    })();
  };

  const handleSeedPhraseCancel = () => {
    setSeedPhraseModal({ ...seedPhraseModal, isOpen: false });
  };

  type ExternalWalletProvider = 'minipay' | 'valora' | 'metamask' | 'trust';

  const resolveInjectedProvider = (target: ExternalWalletProvider): any => {
    const win = window as any;
    const eth = win?.ethereum;
    const providers: any[] = Array.isArray(eth?.providers) ? eth.providers : eth ? [eth] : [];

    if (target === 'minipay') {
      return providers.find((p) => p?.isMiniPay) || (eth?.isMiniPay ? eth : eth);
    }
    if (target === 'valora') {
      return providers.find((p) => p?.isValora) || eth;
    }
    if (target === 'trust') {
      return (
        win?.trustwallet?.ethereum ||
        win?.trustwallet ||
        providers.find((p) => p?.isTrust || p?.isTrustWallet) ||
        (eth?.isTrust || eth?.isTrustWallet ? eth : null)
      );
    }
    if (target === 'metamask') {
      return (
        providers.find((p) => p?.isMetaMask && !p?.isTrust && !p?.isTrustWallet) ||
        (eth?.isMetaMask ? eth : eth)
      );
    }
    return eth;
  };

  const connectExternalWallet = async (target: ExternalWalletProvider = 'minipay') => {
    const providerLabel: Record<ExternalWalletProvider, string> = {
      minipay: 'MiniPay',
      valora: 'Valora',
      metamask: 'MetaMask',
      trust: 'Trust Wallet',
    };
    const eth = resolveInjectedProvider(target);
    if (!eth?.request) {
      const currentUrl = typeof window !== 'undefined' ? window.location.href : '';
      const dappLinks: Partial<Record<ExternalWalletProvider, string>> = {
        metamask: `https://metamask.app.link/dapp/${currentUrl.replace(/^https?:\/\//, '')}`,
        trust: `https://link.trustwallet.com/open_url?coin_id=60&url=${encodeURIComponent(currentUrl)}`,
        valora: `https://valoraapp.com/wc`,
      };
      const deepLink = dappLinks[target];
      toast({
        title: `${providerLabel[target]} not detected in this browser`,
        description: deepLink
          ? `Open Mtaa inside ${providerLabel[target]}'s dApp browser, or use an internal wallet.`
          : `Open Mtaa inside ${providerLabel[target]} (Opera MiniPay) or create an internal wallet.`,
        variant: 'destructive',
      });
      if (deepLink && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)) {
        window.open(deepLink, '_blank', 'noopener,noreferrer');
      }
      return;
    }

    setLoading(true);
    try {
      const accounts = (await eth.request({ method: 'eth_requestAccounts' })) as string[];
      const address = accounts?.[0];
      if (!address) throw new Error('No wallet account selected');

      const chalResp = await authClient.post<any>('/api/v1/wallets/register/challenge', { address });
      const challenge = chalResp?.data ?? chalResp;
      if (!challenge?.message || !challenge?.challengeId) {
        throw new Error('Failed to obtain server challenge');
      }

      const signature = (await eth.request({
        method: 'personal_sign',
        params: [challenge.message, address],
      })) as string;

      const data = await authClient.post<any>('/api/v1/wallets/register', {
        address,
        currency: 'cUSD',
        walletType: 'personal',
        challengeId: challenge.challengeId,
        signature,
      });

      try {
        localStorage.setItem(
          'mtaa_wallet_session',
          JSON.stringify({ address, isConnected: true, balance: '0', chainId: 42220, provider: target })
        );
      } catch {
        // ignore storage errors
      }
      toast({
        title: `${providerLabel[target]} Connected`,
        description: `Connected ${address.slice(0, 6)}...${address.slice(-4)}`,
      });
      setWalletSecurityState('SECURE');
      onWalletCreated?.(data);
    } catch (error) {
      toast({
        title: 'Connection Failed',
        description: error instanceof Error ? error.message : `Unable to connect ${providerLabel[target]}`,
        variant: 'destructive',
      });
    } finally {
      setLoading(false);
    }
  };

  const restoreSetupWallet = async () => {
    if (!restorePassphrase) {
      toast({
        title: 'Passphrase required',
        description: 'Enter the backup password you used when creating your wallet.',
        variant: 'destructive',
      });
      return;
    }

    setLoading(true);
    try {
      let result: { address: string };
      try {
        result = await unlockWallet(restorePassphrase);
      } catch {
        result = await restoreFromServerBackup(restorePassphrase);
      }

      try {
        localStorage.setItem(
          'mtaa_wallet_session',
          JSON.stringify({ address: result.address, isConnected: true, balance: '0', chainId: 42220, provider: 'internal' })
        );
      } catch {
        // ignore storage errors
      }
      toast({
        title: 'Wallet Unlocked',
        description: `Active address: ${result.address.slice(0, 6)}...${result.address.slice(-4)}`,
      });
      setWalletSecurityState('SECURE');
      onWalletCreated?.({ success: true, data: { address: result.address } });
    } catch (error) {
      toast({
        title: 'Restore Failed',
        description: error instanceof Error ? error.message : 'Failed to unlock wallet backup',
        variant: 'destructive',
      });
    } finally {
      setLoading(false);
    }
  };

  const importWallet = async () => {
    if (importMode === 'backup') {
      await restoreSetupWallet();
      return;
    }
    if (importMode === 'mnemonic' && !mnemonicPhrase.trim()) {
      toast({
        title: 'Error',
        description: 'Please enter your 12 or 24-word recovery phrase',
        variant: 'destructive',
      });
      return;
    }
    if (importMode === 'privateKey' && !privateKey.trim()) {
      toast({
        title: "Error",
        description: "Please enter a private key",
        variant: "destructive"
      });
      return;
    }

    setLoading(true);
    try {
      // Do not send raw private keys or phrases to the server. Request a server challenge, sign it locally, then submit.
      let wallet: { address: `0x${string}`; publicKey: `0x${string}`; signMessage: (args: { message: string }) => Promise<`0x${string}`> };
      if (importMode === 'mnemonic') {
        const { mnemonicToAccount } = await import('viem/accounts');
        const account = mnemonicToAccount(mnemonicPhrase.trim());
        wallet = {
          address: account.address,
          publicKey: account.publicKey,
          signMessage: ({ message }) => account.signMessage({ message }),
        };
      } else {
        const rawPk = privateKey.trim();
        const pk = (rawPk.startsWith('0x') ? rawPk : `0x${rawPk}`) as `0x${string}`;
        const { privateKeyToAccount } = await import('viem/accounts');
        const account = privateKeyToAccount(pk);
        wallet = {
          address: account.address,
          publicKey: account.publicKey,
          signMessage: ({ message }) => account.signMessage({ message }),
        };
      }
      const address = wallet.address;

      // Request server challenge (nonce + message) via authClient
      const chalResp = await authClient.post<any>('/api/v1/wallets/register/challenge', { address });
      const challenge = chalResp?.data ?? chalResp;
      if (!challenge?.message || !challenge?.challengeId) throw new Error('Failed to obtain server challenge');

      // Sign server challenge locally
      const signature = await wallet.signMessage({ message: challenge.message });

      // Register only the public address and signed challenge; private key stays in this browser.
      const data = await authClient.post<any>('/api/v1/wallets/register', {
        address,
        currency: 'cUSD',
        walletType: 'personal',
        challengeId: challenge.challengeId,
        signature,
        publicKey: wallet.publicKey,
      });

      if (data?.success || data?.data?.walletId || data?.walletId) {
        try {
          localStorage.setItem(
            'mtaa_wallet_session',
            JSON.stringify({ address, isConnected: true, balance: '0', chainId: 42220, provider: 'internal' })
          );
        } catch {
          // ignore storage errors
        }
        toast({ title: "Wallet Imported Successfully", description: `Wallet address: ${address.slice(0, 8)}...` });
        onWalletCreated?.(data);
        setWalletSecurityState('AT_RISK');
      } else {
        throw new Error(data?.error || data?.message || 'Failed to import wallet');
      }
    } catch (error) {
      toast({
        title: "Error",
        description: error instanceof Error ? error.message : 'Failed to import wallet',
        variant: "destructive"
      });
    } finally {
      setLoading(false);
    }
  };

  const initializeAssets = async (walletAddress?: string) => {
    try {
      const response = await fetch('/api/v1/wallets/setup/assets/initialize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId,
          assets: assets.slice(1) // Skip first asset as it's already created
        })
      });

      const data = await response.json();
      
      if (data.success) {
        toast({
          title: "Assets Initialized",
          description: `${data.data.summary.newVaults} new vaults created`
        });
      }
    } catch (error) {
      console.error('Failed to initialize additional assets:', error);
    }
  };

  const addAsset = () => {
    setAssets([...assets, { currency: 'cUSD', initialAmount: 0, monthlyGoal: 0 }]);
  };

  const removeAsset = (index: number) => {
    if (assets.length > 1) {
      setAssets(assets.filter((_, i) => i !== index));
    }
  };

  const updateAsset = (index: number, field: keyof Asset, value: string | number) => {
    const updated = [...assets];
    updated[index] = { ...updated[index], [field]: value };
    setAssets(updated);
  };

  return (
    <div className="max-w-4xl mx-auto p-4 sm:p-6 space-y-6 text-white">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <div className="h-12 w-12 rounded-xl bg-gradient-to-br from-orange-500 to-amber-600 flex items-center justify-center shadow-lg shadow-orange-500/20 shrink-0">
            <Wallet className="h-6 w-6 text-white" />
          </div>
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold text-white">Setup Your Mtaa Wallet</h1>
            <p className="text-slate-400 text-sm sm:text-base">Create a new non-custodial wallet or import an existing one</p>
          </div>
        </div>
        <div>
          <div className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full border ${walletSecurityState === 'SECURE' ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300' : walletSecurityState === 'UNBACKED' ? 'bg-amber-500/15 border-amber-500/40 text-amber-300' : walletSecurityState === 'AT_RISK' ? 'bg-rose-500/15 border-rose-500/40 text-rose-300' : 'bg-slate-800 border-slate-700 text-slate-300'}`}>
            ● <span className="text-xs font-semibold">{walletSecurityState}</span>
          </div>
        </div>
      </div>

      <Card className="bg-slate-900/90 border-slate-800">
        <CardHeader>
          <CardTitle className="text-white flex items-center gap-2">
            <Shield className="w-5 h-5 text-emerald-400" />
            Non-Custodial Security
          </CardTitle>
          <CardDescription className="text-slate-400">Important information about who controls and recovers this wallet</CardDescription>
        </CardHeader>
        <CardContent>
          <ul className="list-disc ml-5 space-y-1.5 text-sm text-slate-300">
            <li>You own your recovery phrase</li>
            <li>Your keys are never stored by MtaaDAO</li>
            <li>No password reset exists</li>
            <li>Losing your phrase means permanent loss of access</li>
            <li>Backing up your phrase is critical for security</li>
            <li>Private keys are not shared with MtaaDAO or any third party</li>
          </ul>
        </CardContent>
      </Card>

      <Tabs defaultValue="create" className="w-full">
        <TabsList className="grid w-full grid-cols-3 bg-slate-900 border border-slate-800">
          <TabsTrigger value="create">Create New Wallet</TabsTrigger>
          <TabsTrigger value="connect">Connect External</TabsTrigger>
          <TabsTrigger value="import">Import / Restore</TabsTrigger>
        </TabsList>
        
        <TabsContent value="create" className="space-y-6">
          <Card className="bg-slate-900/90 border-slate-800">
            <CardHeader>
              <CardTitle className="text-white">Create New Wallet</CardTitle>
              <CardDescription className="text-slate-400">
                Generate a new non-custodial wallet with multiple currency vaults
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950/60 p-4">
                <Label htmlFor="backup-password" className="text-slate-200">
                  Encrypted Vault Backup Password
                </Label>
                <div className="relative">
                  <Input
                    id="backup-password"
                    type={showBackupPassword ? 'text' : 'password'}
                    value={backupPassword}
                    onChange={(e) => setBackupPassword(e.target.value)}
                    placeholder="12+ chars with uppercase, lowercase, number & symbol"
                    className="bg-slate-900 border-slate-700 text-white pr-10"
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="absolute right-0 top-0 h-full px-3 text-slate-400 hover:text-white"
                    onClick={() => setShowBackupPassword((v) => !v)}
                  >
                    {showBackupPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </Button>
                </div>
                <p className="text-xs text-slate-400">
                  Used locally in your browser to encrypt your recovery backup. Never sent in plaintext.
                </p>
              </div>

              <Alert className="bg-slate-950/70 border-slate-800 text-slate-300">
                <AlertDescription>
                  Your private key will be generated securely in-browser. Back up your 12-word phrase right after creation.
                </AlertDescription>
              </Alert>
              
              <Button 
                onClick={createNewWallet} 
                disabled={loading || backupPassword.length < 12}
                className="w-full bg-gradient-to-r from-orange-500 to-amber-600 hover:from-orange-600 hover:to-amber-700 text-white font-semibold"
                size="lg"
              >
                {loading ? 'Creating Wallet...' : 'Create Wallet & Initialize Vaults'}
              </Button>
            </CardContent>
          </Card>
        </TabsContent>
        
        <TabsContent value="connect" className="space-y-6">
          <Card className="bg-slate-900/90 border-slate-800">
            <CardHeader>
              <CardTitle className="text-white">Connect External Wallet</CardTitle>
              <CardDescription className="text-slate-400">
                Connect MiniPay, Valora, MetaMask, or Trust Wallet and sign a one-time ownership challenge.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <Alert className="bg-slate-950/70 border-slate-800 text-slate-300">
                <AlertDescription>
                  Your external wallet signs transactions directly. MtaaDAO never sees or stores your private key.
                </AlertDescription>
              </Alert>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Button
                  type="button"
                  onClick={() => void connectExternalWallet('minipay')}
                  disabled={loading}
                  className="h-auto py-3.5 px-4 bg-emerald-600 hover:bg-emerald-500 text-white font-semibold justify-start"
                >
                  <div className="text-left">
                    <div className="text-sm font-bold">MiniPay</div>
                    <div className="text-xs font-normal text-emerald-100">Opera MiniPay (Celo cUSD)</div>
                  </div>
                </Button>
                <Button
                  type="button"
                  onClick={() => void connectExternalWallet('valora')}
                  disabled={loading}
                  variant="outline"
                  className="h-auto py-3.5 px-4 border-slate-700 bg-slate-950 hover:bg-slate-800 text-white font-semibold justify-start"
                >
                  <div className="text-left">
                    <div className="text-sm font-bold">Valora</div>
                    <div className="text-xs font-normal text-slate-400">Celo mobile wallet</div>
                  </div>
                </Button>
                <Button
                  type="button"
                  onClick={() => void connectExternalWallet('metamask')}
                  disabled={loading}
                  variant="outline"
                  className="h-auto py-3.5 px-4 border-slate-700 bg-slate-950 hover:bg-slate-800 text-white font-semibold justify-start"
                >
                  <div className="text-left">
                    <div className="text-sm font-bold">MetaMask</div>
                    <div className="text-xs font-normal text-slate-400">Browser extension &amp; mobile</div>
                  </div>
                </Button>
                <Button
                  type="button"
                  onClick={() => void connectExternalWallet('trust')}
                  disabled={loading}
                  variant="outline"
                  className="h-auto py-3.5 px-4 border-slate-700 bg-slate-950 hover:bg-slate-800 text-white font-semibold justify-start"
                >
                  <div className="text-left">
                    <div className="text-sm font-bold">Trust Wallet</div>
                    <div className="text-xs font-normal text-slate-400">Mobile &amp; browser extension</div>
                  </div>
                </Button>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="import" className="space-y-6">
          <Card className="bg-slate-900/90 border-slate-800">
            <CardHeader>
              <CardTitle className="text-white">Import or Restore Wallet</CardTitle>
              <CardDescription className="text-slate-400">
                Unlock the wallet you created during setup, or import using your recovery phrase or private key.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant={importMode === 'backup' ? 'default' : 'outline'}
                  onClick={() => setImportMode('backup')}
                >
                  Unlock Setup Backup
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={importMode === 'mnemonic' ? 'default' : 'outline'}
                  onClick={() => setImportMode('mnemonic')}
                >
                  12/24-Word Phrase
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={importMode === 'privateKey' ? 'default' : 'outline'}
                  onClick={() => setImportMode('privateKey')}
                >
                  Private Key
                </Button>
              </div>

              {importMode === 'backup' && (
                <div>
                  <Label htmlFor="restore-passphrase" className="text-slate-200">
                    Encrypted Backup Password
                  </Label>
                  <Input
                    id="restore-passphrase"
                    type="password"
                    value={restorePassphrase}
                    onChange={(e) => setRestorePassphrase(e.target.value)}
                    placeholder="Enter the password you used during wallet setup"
                    className="mt-1 bg-slate-900 border-slate-700 text-white"
                  />
                </div>
              )}

              {importMode === 'mnemonic' && (
                <div>
                  <Label htmlFor="mnemonic-phrase" className="text-slate-200">
                    Recovery Seed Phrase (12 or 24 words)
                  </Label>
                  <Input
                    id="mnemonic-phrase"
                    type="password"
                    value={mnemonicPhrase}
                    onChange={(e) => setMnemonicPhrase(e.target.value)}
                    placeholder="word1 word2 word3 ..."
                    className="mt-1 bg-slate-900 border-slate-700 text-white"
                  />
                </div>
              )}

              {importMode === 'privateKey' && (
                <div>
                  <Label htmlFor="private-key" className="text-slate-200">Private Key</Label>
                  <div className="relative mt-1">
                    <Input
                      id="private-key"
                      type={showPrivateKey ? "text" : "password"}
                      value={privateKey}
                      onChange={(e) => setPrivateKey(e.target.value)}
                      placeholder="Enter your private key (0x...)"
                      className="pr-10 bg-slate-900 border-slate-700 text-white"
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="absolute right-0 top-0 h-full px-3"
                      onClick={() => setShowPrivateKey(!showPrivateKey)}
                    >
                      {showPrivateKey ? (
                        <EyeOff className="h-4 w-4" />
                      ) : (
                        <Eye className="h-4 w-4" />
                      )}
                    </Button>
                  </div>
                </div>
              )}
              
              <Alert className="bg-slate-950/70 border-slate-800 text-slate-300">
                <AlertDescription>
                  Your keys never leave this browser. Signing happens locally on your device.
                </AlertDescription>
              </Alert>
              
              <Button 
                onClick={importWallet} 
                disabled={
                  loading ||
                  (importMode === 'backup' && !restorePassphrase) ||
                  (importMode === 'mnemonic' && !mnemonicPhrase.trim()) ||
                  (importMode === 'privateKey' && !privateKey.trim())
                }
                className="w-full"
                size="lg"
              >
                <Upload className="h-4 w-4 mr-2" />
                {loading
                  ? 'Processing...'
                  : importMode === 'backup'
                    ? 'Unlock / Restore My Wallet'
                    : 'Import & Connect Wallet'}
              </Button>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <SeedPhraseModal
        isOpen={seedPhraseModal.isOpen}
        seedPhrase={seedPhraseModal.seedPhrase}
        walletAddress={seedPhraseModal.walletAddress}
        onConfirm={handleSeedPhraseConfirmed}
        onCancel={handleSeedPhraseCancel}
      />
    </div>
  );
}
