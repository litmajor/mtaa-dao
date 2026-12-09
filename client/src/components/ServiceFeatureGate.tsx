import React, { type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Lock, Wrench } from 'lucide-react';
import { useFeatures } from '@/contexts/features-context';
import { PageLoading } from '@/components/ui/page-loading';

interface ServiceFeatureGateProps {
  /** Key from server/services/featureService.ts DEFAULT_FEATURES (e.g. "wallet.multisig") */
  featureKey: string;
  /** Content rendered when the feature is enabled */
  children: ReactNode;
  /** Optional display title override when disabled */
  title?: string;
  /** Operator/UX explanation of why this surface is currently gated */
  missingReason?: string;
  /** Live replacement route while this surface is disabled */
  fallbackHref?: string;
  /** CTA label for the replacement route */
  fallbackLabel?: string;
  /** Render a compact inline card for widgets instead of a full-page shell */
  inline?: boolean;
  /** Render nothing at all when disabled (or loading) */
  silent?: boolean;
}

/**
 * ServiceFeatureGate
 *
 * Consumes `FeaturesProvider` (`/api/features` backed by `server/services/featureService.ts`)
 * so unbacked widgets and stub pages stay cleanly gated behind `FEATURE_*` env flags
 * instead of mounting dead forms or zero-filled API stubs.
 */
export const ServiceFeatureGate: React.FC<ServiceFeatureGateProps> = ({
  featureKey,
  children,
  title,
  missingReason,
  fallbackHref,
  fallbackLabel = 'Go to Dashboard',
  inline = false,
  silent = false,
}) => {
  const { isFeatureEnabled, getFeature, loading } = useFeatures();

  if (loading) {
    if (silent) return null;
    if (inline) {
      return (
        <div
          className="rounded-xl border border-border bg-card/60 p-6 animate-pulse"
          aria-busy="true"
          aria-label="Checking feature availability"
        >
          <div className="h-5 w-40 rounded bg-muted mb-3" />
          <div className="h-4 w-72 max-w-full rounded bg-muted" />
        </div>
      );
    }
    return <PageLoading message="Checking feature availability..." />;
  }

  if (isFeatureEnabled(featureKey)) {
    return <>{children}</>;
  }

  if (silent) {
    return null;
  }

  const featureMeta = getFeature(featureKey);
  const heading = title || featureMeta?.name || 'Feature Currently Unavailable';
  const description =
    missingReason ||
    featureMeta?.description ||
    'This workflow is currently disabled while its backend integration is being completed.';
  const envFlagName = `FEATURE_${featureKey.replace(/[^a-zA-Z0-9]+/g, '_').toUpperCase()}`;

  const card = (
    <div
      className={
        inline
          ? 'rounded-2xl border border-[#FF7F3F]/30 bg-card text-card-foreground p-6 shadow-sm'
          : 'w-full max-w-xl rounded-2xl border border-[#FF7F3F]/30 bg-card text-card-foreground p-8 shadow-lg'
      }
      role="region"
      aria-label={heading}
    >
      <div className="flex items-start gap-4">
        <div className="w-11 h-11 rounded-xl bg-[#FF7F3F]/15 border border-[#FF7F3F]/30 flex items-center justify-center flex-shrink-0">
          <Lock className="w-5 h-5 text-[#FF7F3F]" aria-hidden="true" />
        </div>
        <div className="flex-1 min-w-0 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[#FF7F3F]/15 px-2.5 py-0.5 text-xs font-semibold text-[#FF7F3F]">
              <Wrench className="w-3 h-3" aria-hidden="true" />
              Feature Gated
            </span>
            <code className="text-xs font-mono text-muted-foreground">{featureKey}</code>
          </div>
          <h2 className="text-lg font-bold tracking-tight text-foreground">{heading}</h2>
          <p className="text-sm text-muted-foreground leading-relaxed">{description}</p>
          <p className="text-xs text-muted-foreground pt-1">
            Enable via <code className="font-mono text-foreground">{envFlagName}=true</code> once the
            live service is ready.
          </p>

          <div className="pt-3 flex flex-wrap items-center gap-3">
            {fallbackHref && (
              <Link
                to={fallbackHref}
                className="inline-flex items-center gap-2 rounded-lg bg-[#FF7F3F] px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-[#E56D2E] transition-colors"
              >
                {fallbackLabel}
                <ArrowRight className="w-4 h-4" aria-hidden="true" />
              </Link>
            )}
            <Link
              to="/dashboard"
              className="inline-flex items-center rounded-lg border border-border px-4 py-2 text-sm font-medium text-foreground hover:bg-muted transition-colors"
            >
              Back to Dashboard
            </Link>
          </div>
        </div>
      </div>
    </div>
  );

  if (inline) {
    return card;
  }

  return (
    <div className="min-h-[60vh] flex items-center justify-center px-4 py-12">
      {card}
    </div>
  );
};

export default ServiceFeatureGate;
