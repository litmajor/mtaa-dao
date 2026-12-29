import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Home } from 'lucide-react';
import { buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export type WorkspaceEnvironment = 'okedi' | 'yuki' | 'amara';

const ENVIRONMENT_LABELS: Record<WorkspaceEnvironment, string> = {
  okedi: 'Okedi',
  yuki: 'Yuki',
  amara: 'Amara',
};

interface WorkspaceHeaderProps {
  environment: WorkspaceEnvironment;
  title: string;
  description: string;
  context?: ReactNode;
  actions?: ReactNode;
  homeLink?: boolean;
  className?: string;
}

export function WorkspaceHeader({
  environment,
  title,
  description,
  context,
  actions,
  homeLink = true,
  className,
}: WorkspaceHeaderProps) {
  return (
    <header
      data-environment={environment}
      className={cn(
        'rounded-xl border border-border bg-card px-4 py-4 shadow-sm sm:px-6',
        className,
      )}
      aria-labelledby={`${environment}-workspace-title`}
    >
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-md border border-environment-border bg-environment-muted px-2 py-1 text-xs font-semibold uppercase tracking-wide text-environment">
              {ENVIRONMENT_LABELS[environment]}
            </span>
            {context}
          </div>
          <h1
            id={`${environment}-workspace-title`}
            className="text-xl font-semibold text-foreground sm:text-2xl"
          >
            {title}
          </h1>
          <p className="max-w-3xl text-sm text-muted-foreground">{description}</p>
        </div>

        {(homeLink || actions) && (
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {actions}
            {homeLink && (
              <Link
                to="/dashboard"
                className={cn(buttonVariants({ variant: 'outline', size: 'sm' }))}
              >
                <Home className="mr-1.5 h-4 w-4" aria-hidden="true" />
                Mtaa Home
              </Link>
            )}
          </div>
        )}
      </div>
    </header>
  );
}
