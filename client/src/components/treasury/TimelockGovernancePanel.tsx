import React, { useCallback, useEffect, useState } from 'react';
import { useAccount, useSwitchChain } from 'wagmi';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  RefreshCw,
  Shield,
  Sliders,
} from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { useToast } from '@/components/ui/use-toast';
import {
  multisigTreasuryAPI,
  type ChamaTimelockPreset,
  type MultisigConfig,
  type TimelocksUpdateInput,
} from '@/api/multisigTreasuryAPI';

interface TimelockGovernancePanelProps {
  daoId: string;
  onProposalSubmitted?: (result: { approvalId: string; onChainProposalId: string }) => void;
}

type CapMode = 'preset' | 'percent_of_target' | 'explicit_cusd' | 'explicit_kes';

interface CurrentOnchainTimelock {
  smallTransferLimitWei: string | null;
  smallTransferLimitCusd: number | null;
  smallTransferDelaySeconds: number | null;
  largeTransferDelaySeconds: number | null;
}

function formatDelaySeconds(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '—';
  if (seconds < 3600) return `${Math.round(seconds / 60)}m`;
  const hours = seconds / 3600;
  if (hours >= 24 && hours % 24 === 0) return `${hours / 24}d (${hours}h)`;
  return `${Number.isInteger(hours) ? hours : hours.toFixed(1)}h`;
}

export default function TimelockGovernancePanel({
  daoId,
  onProposalSubmitted,
}: TimelockGovernancePanelProps) {
  const { toast } = useToast();
  const { isConnected: walletConnected, chainId: walletChainId } = useAccount();
  const { switchChainAsync, isPending: switchingChain } = useSwitchChain();

  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [daoType, setDaoType] = useState<string>('savings');
  const [userRole, setUserRole] = useState<string>('member');
  const [config, setConfig] = useState<MultisigConfig | null>(null);
  const [currentOnchain, setCurrentOnchain] = useState<CurrentOnchainTimelock | null>(null);
  const [presets, setPresets] = useState<Record<string, ChamaTimelockPreset>>({});

  // Form controls
  const [capMode, setCapMode] = useState<CapMode>('preset');
  const [selectedPreset, setSelectedPreset] = useState<string>('savings');
  const [pctOfTarget, setPctOfTarget] = useState<string>('10');
  const [targetAmountCusd, setTargetAmountCusd] = useState<string>('');
  const [targetAmountKes, setTargetAmountKes] = useState<string>('');
  const [explicitCusd, setExplicitCusd] = useState<string>('100');
  const [explicitKes, setExplicitKes] = useState<string>('15000');
  const [smallDelayHours, setSmallDelayHours] = useState<string>('2');
  const [largeDelayHours, setLargeDelayHours] = useState<string>('24');
  const [reason, setReason] = useState<string>('');

  const [lastSubmitted, setLastSubmitted] = useState<{
    approvalId: string;
    onChainProposalId: string;
  } | null>(null);

  const isAdmin = ['admin', 'creator', 'owner', 'elder'].includes(userRole);

  const loadTimelocks = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [presetRes, configRes] = await Promise.all([
        multisigTreasuryAPI.getTimelockPresets(daoId),
        multisigTreasuryAPI.getConfig(daoId),
      ]);
      setDaoType(presetRes.daoType || 'savings');
      setCurrentOnchain(presetRes.currentOnchain);
      setPresets(presetRes.presets || {});
      setConfig(configRes.config);
      setUserRole(configRes.userRole || 'member');

      const matchedPreset =
        presetRes.presets?.[presetRes.daoType] ??
        Object.values(presetRes.presets || {})[0];
      if (matchedPreset) {
        setSelectedPreset(matchedPreset.preset);
        setSmallDelayHours(String(Math.round(matchedPreset.smallTransferDelaySeconds / 3600)));
        setLargeDelayHours(String(Math.round(matchedPreset.largeTransferDelaySeconds / 3600)));
        setPctOfTarget(String(matchedPreset.smallTransferPctOfTarget));
        setExplicitCusd(String(matchedPreset.smallTransferLimitCusd));
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to load treasury timelock configuration');
    } finally {
      setLoading(false);
    }
  }, [daoId]);

  useEffect(() => {
    if (!daoId) return;
    void loadTimelocks();
  }, [daoId, loadTimelocks]);

  function applyPresetSelection(presetKey: string) {
    setSelectedPreset(presetKey);
    const p = presets[presetKey];
    if (!p) return;
    setSmallDelayHours(String(Math.max(1, Math.round(p.smallTransferDelaySeconds / 3600))));
    setLargeDelayHours(String(Math.max(1, Math.round(p.largeTransferDelaySeconds / 3600))));
    setPctOfTarget(String(p.smallTransferPctOfTarget));
    setExplicitCusd(String(p.smallTransferLimitCusd));
  }

  async function handleProposeTimelocks(e: React.FormEvent) {
    e.preventDefault();
    if (!config?.chamaTreasuryAddress || !config.chainId) {
      toast({
        title: 'Treasury contract required',
        description: 'Deploy and register the DAO ChamaTreasury before updating timelocks.',
        variant: 'destructive',
      });
      return;
    }
    const smallHrs = Number(smallDelayHours);
    const largeHrs = Number(largeDelayHours);
    if (!Number.isFinite(smallHrs) || smallHrs < 1 || !Number.isFinite(largeHrs) || largeHrs < smallHrs) {
      toast({
        title: 'Invalid timelock delays',
        description: 'Small-transfer delay must be >= 1h and <= large-transfer delay (max 720h).',
        variant: 'destructive',
      });
      return;
    }

    const input: TimelocksUpdateInput = {
      preset: selectedPreset,
      smallTransferMode: capMode,
      smallTransferDelayHours: smallHrs,
      largeTransferDelayHours: largeHrs,
      ...(reason.trim() ? { reason: reason.trim() } : {}),
    };

    if (capMode === 'percent_of_target') {
      input.smallTransferPctOfTarget = Number(pctOfTarget);
      if (targetAmountCusd.trim()) input.targetAmountCusd = Number(targetAmountCusd);
      if (targetAmountKes.trim()) input.targetAmountKes = Number(targetAmountKes);
    } else if (capMode === 'explicit_cusd') {
      input.smallTransferLimitCusd = Number(explicitCusd);
    } else if (capMode === 'explicit_kes') {
      input.smallTransferLimitKes = Number(explicitKes);
    }

    setSubmitting(true);
    try {
      if (walletChainId && walletChainId !== config.chainId && switchChainAsync) {
        await switchChainAsync({ chainId: config.chainId });
      }
      const result = await multisigTreasuryAPI.proposeTimelocksUpdate(daoId, input);
      setLastSubmitted({
        approvalId: result.approvalId,
        onChainProposalId: result.onChainProposalId,
      });
      setReason('');
      toast({
        title: 'Timelock update proposed',
        description: `On-chain admin proposal #${result.onChainProposalId} created. Other signers must confirm & execute.`,
      });
      await loadTimelocks();
      onProposalSubmitted?.({
        approvalId: result.approvalId,
        onChainProposalId: result.onChainProposalId,
      });
    } catch (err: any) {
      toast({
        title: 'Timelock proposal failed',
        description: err?.message || 'Unable to propose timelock update',
        variant: 'destructive',
      });
    } finally {
      setSubmitting(false);
    }
  }

  const presetList = Object.values(presets);
  const treasuryDeployed = Boolean(config?.chamaTreasuryAddress && config?.chainId);

  return (
    <Card id="timelocks">
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <CardTitle className="flex items-center gap-2">
            <Sliders className="h-5 w-5 text-[#FF7F3F]" />
            Chama Timelock Controls &amp; Presets
          </CardTitle>
          <CardDescription>
            Configure the small-transfer cUSD/KES threshold and cooling-off delays enforced by <code className="font-mono text-xs">ChamaTreasury.proposeAdmin(SET_TIMELOCKS)</code>.
          </CardDescription>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void loadTimelocks()}
          disabled={loading}
        >
          <RefreshCw className={`h-4 w-4 mr-2 ${loading ? 'motion-safe:animate-spin' : ''}`} />
          Refresh
        </Button>
      </CardHeader>

      <CardContent className="space-y-6">
        {error && (
          <Alert variant="destructive">
            <AlertCircle className="h-4 w-4" />
            <AlertTitle>Unable to load timelock presets</AlertTitle>
            <AlertDescription className="flex items-center justify-between gap-2">
              <span>{error}</span>
              <Button type="button" size="sm" variant="outline" onClick={() => void loadTimelocks()}>
                Retry
              </Button>
            </AlertDescription>
          </Alert>
        )}

        {/* Active On-Chain Timelock Readout */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="rounded-lg border border-border bg-muted/40 p-3">
            <p className="text-xs text-muted-foreground">Active Small-Transfer Cap</p>
            <p className="text-xl font-bold tabular-nums">
              {currentOnchain?.smallTransferLimitCusd !== null &&
              currentOnchain?.smallTransferLimitCusd !== undefined
                ? `${currentOnchain.smallTransferLimitCusd.toLocaleString()} cUSD`
                : 'Not deployed'}
            </p>
            <p className="text-[11px] text-muted-foreground mt-0.5">DAO type: {daoType}</p>
          </div>
          <div className="rounded-lg border border-border bg-muted/40 p-3">
            <p className="text-xs text-muted-foreground">Small-Transfer Delay</p>
            <p className="text-xl font-bold tabular-nums flex items-center gap-1.5">
              <Clock className="h-4 w-4 text-[#FF7F3F]" />
              {formatDelaySeconds(currentOnchain?.smallTransferDelaySeconds)}
            </p>
            <p className="text-[11px] text-muted-foreground mt-0.5">Contract minimum: 1h</p>
          </div>
          <div className="rounded-lg border border-border bg-muted/40 p-3">
            <p className="text-xs text-muted-foreground">Large-Transfer Delay</p>
            <p className="text-xl font-bold tabular-nums flex items-center gap-1.5">
              <Shield className="h-4 w-4 text-emerald-500" />
              {formatDelaySeconds(currentOnchain?.largeTransferDelaySeconds)}
            </p>
            <p className="text-[11px] text-muted-foreground mt-0.5">Contract maximum: 30d</p>
          </div>
        </div>

        {!treasuryDeployed && !loading && (
          <Alert>
            <AlertCircle className="h-4 w-4 text-[#FF7F3F]" />
            <AlertDescription>
              No deployed <code className="font-mono">ChamaTreasury</code> contract is linked to this DAO yet. Deploy and register the treasury before proposing timelock changes.
            </AlertDescription>
          </Alert>
        )}

        {config?.chainId && walletConnected && walletChainId !== config.chainId && (
          <Alert variant="destructive">
            <AlertCircle className="h-4 w-4" />
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
              <span>
                Connected wallet is on chain <strong>{walletChainId}</strong>; timelock governance requires chain{' '}
                <strong>{config.chainId}</strong> ({config.chainId === 42220 ? 'Celo Mainnet' : 'Celo Alfajores'}).
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={switchingChain}
                onClick={() => void switchChainAsync?.({ chainId: config.chainId! })}
              >
                {switchingChain ? 'Switching...' : 'Switch Network'}
              </Button>
            </AlertDescription>
          </Alert>
        )}

        {lastSubmitted && (
          <Alert>
            <CheckCircle2 className="h-4 w-4 text-emerald-500" />
            <AlertTitle>On-chain timelock proposal submitted</AlertTitle>
            <AlertDescription className="text-xs tabular-nums">
              Proposal #{lastSubmitted.onChainProposalId} (Approval ID: <code className="font-mono">{lastSubmitted.approvalId}</code>) is now queued in Treasury Multisig approvals for co-signer confirmation and execution.
            </AlertDescription>
          </Alert>
        )}

        {/* Presets & Governance Form */}
        {isAdmin ? (
          <form onSubmit={handleProposeTimelocks} className="space-y-5">
            {/* Mode selection */}
            <div className="space-y-2">
              <Label>Threshold Calculation Mode</Label>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {(
                  [
                    { id: 'preset', label: 'Chama Preset' },
                    { id: 'percent_of_target', label: '% of Target / Pot' },
                    { id: 'explicit_cusd', label: 'Fixed cUSD' },
                    { id: 'explicit_kes', label: 'Fixed KES' },
                  ] as const
                ).map((modeOption) => (
                  <Button
                    key={modeOption.id}
                    type="button"
                    size="sm"
                    variant={capMode === modeOption.id ? 'primary' : 'outline'}
                    onClick={() => setCapMode(modeOption.id)}
                  >
                    {modeOption.label}
                  </Button>
                ))}
              </div>
            </div>

            {/* Preset cards */}
            {presetList.length > 0 && (
              <div className="space-y-2">
                <Label>{capMode === 'preset' ? 'Select Chama Preset' : 'Base Policy Preset'}</Label>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  {presetList.map((preset) => {
                    const active = selectedPreset === preset.preset;
                    return (
                      <button
                        key={preset.preset}
                        type="button"
                        onClick={() => applyPresetSelection(preset.preset)}
                        className={`text-left rounded-lg border p-3 transition-colors ${
                          active
                            ? 'border-[#FF7F3F] bg-[#FF7F3F]/10'
                            : 'border-border bg-card hover:bg-muted/50'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-semibold text-foreground">{preset.label}</span>
                          {preset.preset === daoType && (
                            <Badge className="bg-[#FF7F3F] text-slate-950 font-semibold text-[11px]">
                              Recommended
                            </Badge>
                          )}
                        </div>
                        <p className="text-xs text-muted-foreground mt-1 tabular-nums">
                          Cap: {preset.smallTransferLimitCusd} cUSD ({preset.smallTransferPctOfTarget}% target) ·{' '}
                          {formatDelaySeconds(preset.smallTransferDelaySeconds)} /{' '}
                          {formatDelaySeconds(preset.largeTransferDelaySeconds)}
                        </p>
                        <p className="text-xs text-muted-foreground/90 mt-1">{preset.rationale}</p>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Dynamic cap inputs */}
            {capMode === 'percent_of_target' && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 rounded-lg border border-border p-4 bg-muted/20">
                <div className="space-y-1.5">
                  <Label htmlFor={`timelock-pct-${daoId}`}>Small-Transfer % of Target</Label>
                  <Input
                    id={`timelock-pct-${daoId}`}
                    type="number"
                    min="1"
                    max="100"
                    step="0.5"
                    value={pctOfTarget}
                    onChange={(e) => setPctOfTarget(e.target.value)}
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor={`timelock-target-cusd-${daoId}`}>Target Pot (cUSD, optional)</Label>
                  <Input
                    id={`timelock-target-cusd-${daoId}`}
                    type="number"
                    min="0"
                    step="any"
                    placeholder="Uses live balance if blank"
                    value={targetAmountCusd}
                    onChange={(e) => setTargetAmountCusd(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor={`timelock-target-kes-${daoId}`}>Target Pot (KES, optional)</Label>
                  <Input
                    id={`timelock-target-kes-${daoId}`}
                    type="number"
                    min="0"
                    step="any"
                    placeholder="Auto-FX via oracle"
                    value={targetAmountKes}
                    onChange={(e) => setTargetAmountKes(e.target.value)}
                  />
                </div>
              </div>
            )}

            {capMode === 'explicit_cusd' && (
              <div className="space-y-1.5 rounded-lg border border-border p-4 bg-muted/20">
                <Label htmlFor={`timelock-cusd-${daoId}`}>Small-Transfer Threshold (cUSD)</Label>
                <Input
                  id={`timelock-cusd-${daoId}`}
                  type="number"
                  min="1"
                  step="any"
                  value={explicitCusd}
                  onChange={(e) => setExplicitCusd(e.target.value)}
                  required
                />
              </div>
            )}

            {capMode === 'explicit_kes' && (
              <div className="space-y-1.5 rounded-lg border border-border p-4 bg-muted/20">
                <Label htmlFor={`timelock-kes-${daoId}`}>
                  Small-Transfer Threshold (KES — converted via oracle on prepare)
                </Label>
                <Input
                  id={`timelock-kes-${daoId}`}
                  type="number"
                  min="100"
                  step="any"
                  value={explicitKes}
                  onChange={(e) => setExplicitKes(e.target.value)}
                  required
                />
              </div>
            )}

            {/* Delays + Governance reason */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor={`timelock-small-delay-${daoId}`}>Small-Transfer Delay (hours, min 1)</Label>
                <Input
                  id={`timelock-small-delay-${daoId}`}
                  type="number"
                  min="1"
                  max="720"
                  step="1"
                  value={smallDelayHours}
                  onChange={(e) => setSmallDelayHours(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`timelock-large-delay-${daoId}`}>Large-Transfer Delay (hours, max 720)</Label>
                <Input
                  id={`timelock-large-delay-${daoId}`}
                  type="number"
                  min="1"
                  max="720"
                  step="1"
                  value={largeDelayHours}
                  onChange={(e) => setLargeDelayHours(e.target.value)}
                  required
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor={`timelock-reason-${daoId}`}>Governance Justification (optional)</Label>
              <Textarea
                id={`timelock-reason-${daoId}`}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Explain why the group is adjusting withdrawal thresholds or cooling-off periods"
                rows={2}
              />
            </div>

            <div className="flex items-center justify-between gap-4 flex-wrap">
              <p className="text-xs text-muted-foreground">
                Requires an authorized treasury signer wallet on chain{' '}
                {config?.chainId ?? 42220} and multi-sig co-signer confirmation before taking effect.
              </p>
              <Button
                type="submit"
                variant="primary"
                disabled={submitting || !treasuryDeployed}
              >
                {submitting ? 'Signing & Recording...' : 'Propose Timelock Update On Chain'}
              </Button>
            </div>
          </form>
        ) : (
          <p className="text-xs text-muted-foreground">
            Only DAO admins or elders with signer permissions can propose on-chain timelock updates.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
