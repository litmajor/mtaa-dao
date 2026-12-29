import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Plus, Shield, Wallet, TrendingUp, AlertTriangle, Lock, ArrowRight } from 'lucide-react';
import { formatDistanceToNow } from 'date-fns';
import { authClient } from '@/utils/authClient';
import { getVaultArchitectureMeta } from '@shared/vaultArchitecture';
import { VaultCreationWizard } from '../vault/VaultCreationWizard';

export default function VaultsWorkspace() {
  const navigate = useNavigate();
  const [vaults, setVaults] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [showWizard, setShowWizard] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const loadVaults = useCallback(async () => {
    setLoading(true);
    setErrorMsg('');
    try {
      const json = await authClient.get('/api/v1/wallets/vaults');
      if (json?.success && Array.isArray(json.data)) {
        setVaults(json.data);
      } else if (Array.isArray(json?.vaults)) {
        setVaults(json.vaults);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load vaults');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadVaults();
  }, [loadVaults]);

  const handleVaultCreated = (vaultId: string) => {
    setShowWizard(false);
    void loadVaults();
    if (vaultId) {
      navigate(`/vaults/${vaultId}`);
    }
  };

  const getVaultIcon = (type: string) => {
    switch (type) {
      case 'savings':
        return <Shield className="h-5 w-5 text-primary" aria-hidden="true" />;
      case 'locked_savings':
        return <Lock className="h-5 w-5 text-primary" aria-hidden="true" />;
      case 'yield':
        return <TrendingUp className="h-5 w-5 text-primary" aria-hidden="true" />;
      default:
        return <Wallet className="h-5 w-5 text-primary" aria-hidden="true" />;
    }
  };

  const formatAmount = (amount: string, currency: string) => {
    const val = parseFloat(amount || '0');
    const safeVal = Number.isFinite(val) ? val : 0;
    return `${safeVal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })} ${currency || 'cUSD'}`;
  };

  if (showWizard) {
    return (
      <div className="max-w-3xl mx-auto space-y-4">
        <Button
          variant="ghost"
          onClick={() => setShowWizard(false)}
          className="text-muted-foreground hover:text-foreground"
        >
          ← Back to Vaults
        </Button>
        <VaultCreationWizard onClose={() => setShowWizard(false)} onSuccess={handleVaultCreated} />
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-in fade-in duration-300">
      <div className="flex flex-col md:flex-row gap-4 justify-between items-start md:items-center">
        <div>
          <h2 className="text-2xl font-bold text-foreground flex items-center gap-2">
            <Shield className="h-6 w-6 text-primary" aria-hidden="true" />
            My Vaults
          </h2>
          <p className="text-muted-foreground text-sm">
            Manage your personal savings, locked funds, and yield strategies.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => navigate('/vaults')}>
            Open Vaults Hub
          </Button>
          <Button
            onClick={() => {
              if (vaults.length >= 3) {
                setErrorMsg('You have reached the maximum limit of 3 personal vaults on the Free tier.');
                return;
              }
              setShowWizard(true);
            }}
          >
            <Plus className="h-4 w-4 mr-2" aria-hidden="true" />
            Create Vault
          </Button>
        </div>
      </div>

      {errorMsg && (
        <div className="bg-destructive/10 border border-destructive/40 text-destructive p-4 rounded-lg flex items-center gap-3">
          <AlertTriangle className="h-5 w-5 shrink-0" aria-hidden="true" />
          <p className="text-sm">{errorMsg}</p>
        </div>
      )}

      {loading ? (
        <div className="py-12 text-center text-muted-foreground">Loading your vaults...</div>
      ) : vaults.length === 0 ? (
        <Card className="border-dashed">
          <CardContent className="flex flex-col items-center justify-center py-14 text-center">
            <div className="h-14 w-14 bg-muted rounded-full flex items-center justify-center mb-4">
              <Shield className="h-7 w-7 text-muted-foreground" aria-hidden="true" />
            </div>
            <h3 className="text-xl font-medium text-foreground mb-2">No Vaults Yet</h3>
            <p className="text-muted-foreground text-sm max-w-md mb-6">
              Create a vault to lock your savings, earn yield, or manage personal funds separately from your main wallet.
            </p>
            <Button onClick={() => setShowWizard(true)}>
              Create Your First Vault
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {vaults.map((vault) => {
            const archMeta = getVaultArchitectureMeta(vault.vaultType, vault.address);
            return (
              <Card
                key={vault.id}
                className="hover:border-primary/50 transition-colors cursor-pointer"
                onClick={() => navigate(`/vaults/${vault.id}`)}
              >
                <CardHeader className="pb-2 flex flex-row items-start justify-between gap-2">
                  <div className="min-w-0">
                    <CardTitle className="text-lg text-foreground flex items-center gap-2 mb-1 truncate">
                      {getVaultIcon(vault.vaultType)}
                      <span className="truncate">{vault.name}</span>
                    </CardTitle>
                    <CardDescription className="capitalize">
                      {(vault.vaultType || 'regular').replace(/_/g, ' ')}
                    </CardDescription>
                  </div>
                  <Badge variant={vault.status === 'DEPLOYMENT_PENDING' ? 'secondary' : 'outline'}>
                    {(vault.status || 'ACTIVE').replace(/_/g, ' ')}
                  </Badge>
                </CardHeader>
                <CardContent>
                  <div className="mt-3">
                    <p className="text-xs text-muted-foreground mb-1">Recorded Balance</p>
                    <p className="text-2xl font-bold text-foreground">
                      {formatAmount(vault.balance, vault.currency)}
                    </p>
                  </div>
                  <div className="mt-3">
                    <Badge variant="outline" className="text-xs font-normal">
                      {archMeta.badgeLabel}
                    </Badge>
                  </div>
                  <div className="mt-5 flex items-center justify-between text-xs text-muted-foreground">
                    <span>
                      {vault.createdAt
                        ? `Created ${formatDistanceToNow(new Date(vault.createdAt), { addSuffix: true })}`
                        : 'Active'}
                    </span>
                    <span className="text-primary font-medium inline-flex items-center gap-1">
                      Manage <ArrowRight className="h-3 w-3" aria-hidden="true" />
                    </span>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
