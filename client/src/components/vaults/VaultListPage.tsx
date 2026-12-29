/**
 * Unified Vaults Hub (/vaults)
 *
 * Theme-aware, non-custodial vault directory backed by /api/v1/wallets/vaults.
 * Distinguishes personal containers, on-chain SavingsVaults, Yield Vaults, and DAO Treasuries.
 */

import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Shield,
  Wallet,
  TrendingUp,
  Users,
  Plus,
  RefreshCw,
  AlertTriangle,
  ArrowRight,
  Lock,
} from 'lucide-react';
import { formatDistanceToNow } from 'date-fns';
import { authClient } from '@/utils/authClient';
import { getVaultArchitectureMeta } from '@shared/vaultArchitecture';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { VaultCreationWizard } from '@/components/vault/VaultCreationWizard';

interface VaultRecord {
  id: string;
  name: string;
  description?: string | null;
  vaultType?: string | null;
  currency?: string | null;
  balance?: string | null;
  address?: string | null;
  status?: string | null;
  isActive?: boolean | null;
  lockedUntil?: string | null;
  createdAt?: string | null;
}

type VaultFilter = 'all' | 'savings' | 'locked_savings' | 'yield' | 'regular' | 'dao_treasury';

function formatVaultAmount(amount: string | null | undefined, currency: string | null | undefined): string {
  const num = parseFloat(amount || '0');
  const safeNum = Number.isFinite(num) ? num : 0;
  const code = currency || 'cUSD';
  return `${safeNum.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })} ${code}`;
}

function getVaultTypeIcon(type: string | null | undefined) {
  switch (type) {
    case 'savings':
      return <Shield className="h-5 w-5 text-primary" aria-hidden="true" />;
    case 'locked_savings':
      return <Lock className="h-5 w-5 text-primary" aria-hidden="true" />;
    case 'yield':
      return <TrendingUp className="h-5 w-5 text-primary" aria-hidden="true" />;
    case 'dao_treasury':
      return <Users className="h-5 w-5 text-primary" aria-hidden="true" />;
    default:
      return <Wallet className="h-5 w-5 text-primary" aria-hidden="true" />;
  }
}

function getStatusBadgeVariant(status: string | null | undefined, isActive: boolean | null | undefined) {
  if (status === 'DEPLOYMENT_FAILED') return 'destructive' as const;
  if (status === 'DEPLOYMENT_PENDING') return 'secondary' as const;
  if (isActive === false || status === 'PAUSED') return 'outline' as const;
  return 'default' as const;
}

export default function VaultListPage() {
  const navigate = useNavigate();
  const [vaults, setVaults] = useState<VaultRecord[]>([]);
  const [filter, setFilter] = useState<VaultFilter>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showCreateDialog, setShowCreateDialog] = useState(false);

  const fetchVaults = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await authClient.get('/api/v1/wallets/vaults');
      if (res?.success && Array.isArray(res.data)) {
        setVaults(res.data);
      } else if (Array.isArray(res?.vaults)) {
        setVaults(res.vaults);
      } else {
        setVaults([]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load vaults');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchVaults();
  }, [fetchVaults]);

  const filteredVaults = vaults.filter((v) => {
    if (filter === 'all') return true;
    return (v.vaultType || 'regular') === filter;
  });

  const handleCreated = (vaultId: string) => {
    setShowCreateDialog(false);
    void fetchVaults();
    if (vaultId) {
      navigate(`/vaults/${vaultId}`);
    }
  };

  return (
    <div className="min-h-screen bg-background text-foreground">
      <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8 space-y-6">
        {/* Header */}
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight flex items-center gap-2">
              <Shield className="h-6 w-6 text-primary" aria-hidden="true" />
              Vaults &amp; Savings
            </h1>
            <p className="text-sm text-muted-foreground mt-1">
              Non-custodial savings vaults, time-locked goals, and strategy containers under your wallet control.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void fetchVaults()}
              disabled={loading}
              aria-label="Refresh vaults"
            >
              <RefreshCw className={`h-4 w-4 mr-2 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              Refresh
            </Button>
            <Button size="sm" onClick={() => setShowCreateDialog(true)}>
              <Plus className="h-4 w-4 mr-2" aria-hidden="true" />
              Create Vault
            </Button>
          </div>
        </div>

        {/* Filter bar */}
        <div className="flex flex-wrap gap-2 border-b border-border pb-4" role="tablist" aria-label="Filter vaults by type">
          {[
            { id: 'all', label: 'All Vaults' },
            { id: 'savings', label: 'Savings' },
            { id: 'locked_savings', label: 'Locked Savings' },
            { id: 'yield', label: 'Yield' },
            { id: 'regular', label: 'Personal' },
            { id: 'dao_treasury', label: 'DAO Treasury' },
          ].map((tab) => {
            const active = filter === tab.id;
            return (
              <Button
                key={tab.id}
                role="tab"
                aria-selected={active}
                variant={active ? 'default' : 'outline'}
                size="sm"
                onClick={() => setFilter(tab.id as VaultFilter)}
              >
                {tab.label}
              </Button>
            );
          })}
        </div>

        {/* Error State */}
        {error && (
          <Card className="border-destructive/40 bg-destructive/10">
            <CardContent className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 py-4">
              <div className="flex items-center gap-2 text-destructive text-sm">
                <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{error}</span>
              </div>
              <Button variant="outline" size="sm" onClick={() => void fetchVaults()}>
                Retry
              </Button>
            </CardContent>
          </Card>
        )}

        {/* Loading / Empty / Grid */}
        {loading ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {[1, 2, 3].map((i) => (
              <Card key={i} className="animate-pulse">
                <CardHeader>
                  <div className="h-5 w-1/2 bg-muted rounded" />
                  <div className="h-4 w-1/3 bg-muted rounded mt-2" />
                </CardHeader>
                <CardContent>
                  <div className="h-8 w-2/3 bg-muted rounded" />
                </CardContent>
              </Card>
            ))}
          </div>
        ) : filteredVaults.length === 0 ? (
          <Card className="border-dashed">
            <CardContent className="flex flex-col items-center justify-center py-14 text-center">
              <div className="h-12 w-12 rounded-full bg-muted flex items-center justify-center mb-4">
                <Shield className="h-6 w-6 text-muted-foreground" aria-hidden="true" />
              </div>
              <h2 className="text-lg font-semibold">No vaults found</h2>
              <p className="text-sm text-muted-foreground max-w-md mt-1 mb-5">
                {filter === 'all'
                  ? 'Create a savings, locked savings, or personal vault to organize funds under your own wallet.'
                  : 'No vaults match this filter yet. Try another category or create a new vault.'}
              </p>
              <Button onClick={() => setShowCreateDialog(true)}>
                <Plus className="h-4 w-4 mr-2" aria-hidden="true" />
                Create Vault
              </Button>
            </CardContent>
          </Card>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredVaults.map((vault) => {
              const archMeta = getVaultArchitectureMeta(vault.vaultType, vault.address);
              const statusLabel = vault.status || (vault.isActive === false ? 'PAUSED' : 'ACTIVE');
              return (
                <Card
                  key={vault.id}
                  className="flex flex-col justify-between hover:border-primary/50 transition-colors"
                >
                  <CardHeader className="pb-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <CardTitle className="text-base sm:text-lg flex items-center gap-2 truncate">
                          {getVaultTypeIcon(vault.vaultType)}
                          <span className="truncate">{vault.name}</span>
                        </CardTitle>
                        <CardDescription className="capitalize mt-1">
                          {(vault.vaultType || 'regular').replace(/_/g, ' ')}
                        </CardDescription>
                      </div>
                      <Badge variant={getStatusBadgeVariant(vault.status, vault.isActive)}>
                        {statusLabel.replace(/_/g, ' ')}
                      </Badge>
                    </div>
                  </CardHeader>

                  <CardContent className="space-y-4">
                    <div>
                      <p className="text-xs text-muted-foreground">Recorded Balance</p>
                      <p className="text-2xl font-bold tracking-tight mt-0.5">
                        {formatVaultAmount(vault.balance, vault.currency)}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="outline" className="text-xs font-normal">
                        {archMeta.badgeLabel}
                      </Badge>
                      {vault.address && (
                        <span className="text-xs text-muted-foreground font-mono">
                          {vault.address.slice(0, 6)}...{vault.address.slice(-4)}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center justify-between pt-2 border-t border-border text-xs text-muted-foreground">
                      <span>
                        {vault.createdAt
                          ? `Created ${formatDistanceToNow(new Date(vault.createdAt), { addSuffix: true })}`
                          : 'Active vault'}
                      </span>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-8 px-2 text-primary"
                        onClick={() => navigate(`/vaults/${vault.id}`)}
                      >
                        Open
                        <ArrowRight className="h-3.5 w-3.5 ml-1" aria-hidden="true" />
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}
      </div>

      <Dialog open={showCreateDialog} onOpenChange={setShowCreateDialog}>
        <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Create Vault</DialogTitle>
          </DialogHeader>
          <VaultCreationWizard
            onClose={() => setShowCreateDialog(false)}
            onSuccess={handleCreated}
          />
        </DialogContent>
      </Dialog>
    </div>
  );
}
