import React, { useEffect, useState } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import { Shield, AlertTriangle, Sliders, DollarSign, TrendingDown, Power } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import {
  getRiskSettings,
  updateRiskSettings as updateApiRiskSettings,
  setRiskKillSwitch,
} from '@/api/yukiApi';
import { useYukiStore } from '@/stores/useYukiStore';

interface RiskSettingsState {
  maxDrawdownPct: number;
  maxLeverage: number;
  maxSingleOrderUsd: number;
  maxDailyVolumeUsd: number;
  allowedAssets: string[];
  autoStopLossEnabled: boolean;
  autoStopLossPct: number;
  killSwitchActive: boolean;
}

const DEFAULT_RISK_SETTINGS: RiskSettingsState = {
  maxDrawdownPct: 15,
  maxLeverage: 3,
  maxSingleOrderUsd: 25000,
  maxDailyVolumeUsd: 100000,
  allowedAssets: [],
  autoStopLossEnabled: true,
  autoStopLossPct: 5,
  killSwitchActive: false,
};

export default function RiskControls() {
  const { toast } = useToast();
  const updateRiskSettingsStore = useYukiStore((state) => state.updateRiskSettings);

  const { data: serverSettings, isLoading, isError, refetch } = useQuery({
    queryKey: ['yukiRiskSettings'],
    queryFn: async () => {
      const res: any = await getRiskSettings();
      return (res?.data || res || null) as RiskSettingsState | null;
    },
  });

  const [settings, setSettings] = useState<RiskSettingsState>(DEFAULT_RISK_SETTINGS);
  const [allowedAssetsText, setAllowedAssetsText] = useState('');

  useEffect(() => {
    if (serverSettings) {
      const normalized: RiskSettingsState = {
        maxDrawdownPct: Number(serverSettings.maxDrawdownPct ?? 15),
        maxLeverage: Number(serverSettings.maxLeverage ?? 3),
        maxSingleOrderUsd: Number(serverSettings.maxSingleOrderUsd ?? 25000),
        maxDailyVolumeUsd: Number(serverSettings.maxDailyVolumeUsd ?? 100000),
        allowedAssets: Array.isArray(serverSettings.allowedAssets) ? serverSettings.allowedAssets : [],
        autoStopLossEnabled: Boolean(serverSettings.autoStopLossEnabled ?? true),
        autoStopLossPct: Number(serverSettings.autoStopLossPct ?? 5),
        killSwitchActive: Boolean(serverSettings.killSwitchActive ?? false),
      };
      setSettings(normalized);
      setAllowedAssetsText(normalized.allowedAssets.join(', '));
      updateRiskSettingsStore(normalized);
    }
  }, [serverSettings, updateRiskSettingsStore]);

  const mutation = useMutation({
    mutationFn: async (newSettings: RiskSettingsState) => {
      const parsedAssets = allowedAssetsText
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);
      return updateApiRiskSettings({ ...newSettings, allowedAssets: parsedAssets });
    },
    onSuccess: (_res, newSettings) => {
      toast({
        title: 'Risk Settings Saved',
        description: 'Your database-enforced CEX risk limits have been updated.',
      });
      updateRiskSettingsStore(newSettings);
      refetch();
    },
    onError: (err: any) => {
      toast({
        title: 'Save Failed',
        description: err?.message || 'Failed to save risk settings.',
        variant: 'destructive',
      });
    },
  });

  const killSwitchMutation = useMutation({
    mutationFn: async (active: boolean) => setRiskKillSwitch(active),
    onSuccess: (res: any, active) => {
      const updated = res?.data || { ...settings, killSwitchActive: active };
      setSettings((prev) => ({ ...prev, killSwitchActive: Boolean(updated.killSwitchActive ?? active) }));
      updateRiskSettingsStore(updated);
      toast({
        title: active ? 'Emergency Kill Switch Activated' : 'Trading Resumed',
        description: active
          ? 'All manual and automated CEX orders are now blocked.'
          : 'CEX order placement is enabled within your configured limits.',
        variant: active ? 'destructive' : 'default',
      });
      refetch();
    },
    onError: (err: any) => {
      toast({
        title: 'Kill Switch Error',
        description: err?.message || 'Failed to toggle kill switch.',
        variant: 'destructive',
      });
    },
  });

  const handleSave = () => mutation.mutate(settings);

  const handleReset = () => {
    setSettings(DEFAULT_RISK_SETTINGS);
    setAllowedAssetsText('');
  };

  const riskScore = settings.maxDrawdownPct + settings.maxLeverage * 5 + (settings.maxSingleOrderUsd > 50000 ? 15 : 0);
  const riskLevel = riskScore > 50 ? 'high' : riskScore > 30 ? 'medium' : 'low';

  if (isLoading) {
    return <div className="text-slate-400 p-4">Loading risk settings...</div>;
  }

  return (
    <div className="bg-slate-900 text-white rounded-xl max-w-4xl mx-auto">
      <div className="p-6 border-b border-slate-700 flex flex-wrap justify-between items-center gap-4">
        <div>
          <h2 className="text-xl font-bold flex items-center gap-2">
            <Shield className="h-5 w-5 text-blue-400" />
            Risk Controls & Limits
          </h2>
          <p className="text-sm text-slate-400 mt-1">
            Enforced server-side before every CEX spot, futures, strategy, TWAP, and arbitrage order.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button
            onClick={() => killSwitchMutation.mutate(!settings.killSwitchActive)}
            disabled={killSwitchMutation.isPending}
            className={`px-3 py-1.5 rounded text-sm font-semibold flex items-center gap-2 border transition-colors ${
              settings.killSwitchActive
                ? 'bg-rose-600 hover:bg-rose-500 text-white border-rose-400'
                : 'bg-slate-800 hover:bg-slate-700 text-rose-300 border-rose-500/40'
            }`}
          >
            <Power className="h-4 w-4" />
            {settings.killSwitchActive ? 'Kill Switch: ON (Resume)' : 'Activate Kill Switch'}
          </button>
          <div
            className={`px-3 py-1.5 rounded text-sm font-semibold flex items-center gap-2 ${
              riskLevel === 'high'
                ? 'bg-rose-500/20 text-rose-400 border border-rose-500/50'
                : riskLevel === 'medium'
                  ? 'bg-amber-500/20 text-amber-400 border border-amber-500/50'
                  : 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/50'
            }`}
          >
            <AlertTriangle className="h-4 w-4" />
            {riskLevel.toUpperCase()} RISK
          </div>
        </div>
      </div>

      {isError && (
        <div className="mx-6 mt-4 p-3 rounded-lg bg-amber-500/10 border border-amber-500/40 text-xs text-amber-200 flex justify-between items-center">
          <span>Unable to load saved risk settings from server. Showing default bounds until saved.</span>
          <button onClick={() => refetch()} className="underline font-semibold">Retry</button>
        </div>
      )}

      <div className="p-6 space-y-8">
        <section>
          <h3 className="text-lg font-semibold flex items-center gap-2 mb-4">
            <Sliders className="h-4 w-4 text-slate-400" /> Order & Leverage Ceilings
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="bg-slate-800 p-4 rounded-lg border border-slate-700">
              <label className="block text-sm font-medium text-slate-300 mb-2">Max Single Order (USD)</label>
              <input
                type="number"
                min="1"
                value={settings.maxSingleOrderUsd}
                onChange={(e) => setSettings({ ...settings, maxSingleOrderUsd: Number(e.target.value) || 0 })}
                className="w-full bg-slate-900 border border-slate-600 rounded px-3 py-2 text-white"
              />
            </div>
            <div className="bg-slate-800 p-4 rounded-lg border border-slate-700">
              <label className="block text-sm font-medium text-slate-300 mb-2">Maximum Leverage (x)</label>
              <input
                type="range"
                min="1"
                max="20"
                step="1"
                value={settings.maxLeverage}
                onChange={(e) => setSettings({ ...settings, maxLeverage: parseInt(e.target.value, 10) })}
                className="w-full accent-purple-500"
              />
              <div className="text-right text-lg font-bold text-purple-400">{settings.maxLeverage}x</div>
            </div>
          </div>
        </section>

        <section>
          <h3 className="text-lg font-semibold flex items-center gap-2 mb-4">
            <TrendingDown className="h-4 w-4 text-slate-400" /> Exposure & Drawdown Protection
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="bg-slate-800 p-4 rounded-lg border border-slate-700">
              <label className="block text-sm font-medium text-slate-300 mb-2">Max Portfolio Drawdown (%)</label>
              <input
                type="range"
                min="1"
                max="50"
                step="1"
                value={settings.maxDrawdownPct}
                onChange={(e) => setSettings({ ...settings, maxDrawdownPct: parseInt(e.target.value, 10) })}
                className="w-full accent-orange-500"
              />
              <div className="text-right text-lg font-bold text-orange-400">{settings.maxDrawdownPct}%</div>
            </div>
            <div className="bg-slate-800 p-4 rounded-lg border border-slate-700">
              <label className="block text-sm font-medium text-slate-300 mb-2">Max 24h Volume Limit (USD)</label>
              <input
                type="number"
                min="1"
                value={settings.maxDailyVolumeUsd}
                onChange={(e) => setSettings({ ...settings, maxDailyVolumeUsd: Number(e.target.value) || 0 })}
                className="w-full bg-slate-900 border border-slate-600 rounded px-3 py-2 text-white"
              />
            </div>
            <div className="bg-slate-800 p-4 rounded-lg border border-slate-700 col-span-1 md:col-span-2 flex items-center justify-between">
              <div>
                <div className="font-medium text-slate-200">Auto Stop-Loss</div>
                <div className="text-sm text-slate-400">Default stop-loss percentage for strategy and futures positions</div>
              </div>
              <div className="flex items-center gap-3">
                <input
                  type="number"
                  disabled={!settings.autoStopLossEnabled}
                  value={settings.autoStopLossPct}
                  onChange={(e) => setSettings({ ...settings, autoStopLossPct: Number(e.target.value) || 0 })}
                  className="w-20 bg-slate-900 border border-slate-600 rounded px-3 py-2 text-white disabled:opacity-50"
                />
                <span className="text-slate-400">%</span>
                <button
                  onClick={() => setSettings({ ...settings, autoStopLossEnabled: !settings.autoStopLossEnabled })}
                  className={`w-12 h-6 rounded-full relative transition-colors ${settings.autoStopLossEnabled ? 'bg-blue-600' : 'bg-slate-600'}`}
                >
                  <span className={`absolute top-1 left-1 bg-white w-4 h-4 rounded-full transition-transform ${settings.autoStopLossEnabled ? 'translate-x-6' : ''}`}></span>
                </button>
              </div>
            </div>
          </div>
        </section>

        <section>
          <h3 className="text-lg font-semibold flex items-center gap-2 mb-4">
            <DollarSign className="h-4 w-4 text-slate-400" /> Asset Allowlist (Optional)
          </h3>
          <div className="bg-slate-800 p-4 rounded-lg border border-slate-700">
            <label className="block text-sm font-medium text-slate-300 mb-2">
              Allowed Base Assets (comma-separated, leave blank to allow all)
            </label>
            <input
              type="text"
              placeholder="e.g. BTC, ETH, CELO, SOL"
              value={allowedAssetsText}
              onChange={(e) => setAllowedAssetsText(e.target.value)}
              className="w-full bg-slate-900 border border-slate-600 rounded px-3 py-2 text-white"
            />
          </div>
        </section>
      </div>

      <div className="p-6 border-t border-slate-700 flex justify-end gap-4 bg-slate-800/50 rounded-b-xl">
        <button
          onClick={handleReset}
          className="px-4 py-2 rounded text-slate-300 hover:text-white border border-slate-600 hover:bg-slate-700 transition-colors font-medium text-sm"
        >
          Reset Defaults
        </button>
        <button
          onClick={handleSave}
          disabled={mutation.isPending}
          className="px-6 py-2 rounded bg-blue-600 hover:bg-blue-700 text-white font-medium text-sm transition-colors disabled:opacity-50"
        >
          {mutation.isPending ? 'Saving...' : 'Save Changes'}
        </button>
      </div>
    </div>
  );
}
