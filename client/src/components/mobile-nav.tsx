import { Link, useLocation } from 'react-router-dom';
import { useEffect, useState } from 'react';
import { Bell, MoreHorizontal } from 'lucide-react';
import { Button, buttonVariants } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet';
import { useAuth, isAdminUser } from '@/hooks/useAuth';
import { isAnyRouteActive, isRouteActive } from '@/utils/navActive';
import { useEnvironmentSwitch } from '@/contexts/persona-context';
import { resolveEnvironmentRoute } from '@/utils/environmentRoutes';
import {
  ENVIRONMENT_NAV_ITEMS,
  MAIN_NAV_ITEMS,
  MOBILE_PRIMARY_NAV_ITEMS,
  MOBILE_TOP_NAV_ITEMS,
  getMoreMenuSections,
} from '@/config/navigationRegistry';
import { DaoContextSelector } from './DaoContextSelector';
import NotificationCenter from './NotificationCenter';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';

export function MobileNav() {
  const location = useLocation();
  const [showMore, setShowMore] = useState(false);
  const { user } = useAuth();
  const { switchEnvironment, isSwitching } = useEnvironmentSwitch();
  const resolvedRoute = resolveEnvironmentRoute(location.pathname, location.search);
  const currentEnvironment =
    resolvedRoute.kind === 'environment' ? resolvedRoute.environment : null;

  useEffect(() => {
    document.documentElement.dataset.environment = currentEnvironment ?? 'home';
  }, [currentEnvironment]);

  const isActive = (path: string) => isRouteActive(location.pathname, path);
  const isDaoContextRelevant =
    (resolvedRoute.kind === 'environment' && resolvedRoute.environment === 'okedi')
    || isAnyRouteActive(
      location.pathname,
      MAIN_NAV_ITEMS.find((item) => item.id === 'dao')?.matchPrefixes ?? [],
    );
  const primaryNavItems = MOBILE_PRIMARY_NAV_ITEMS;
  const topNavItems = MOBILE_TOP_NAV_ITEMS;
  const moreMenuSections = getMoreMenuSections(isAdminUser(user));
  const isHomeRoute =
    resolvedRoute.kind === 'home'
    && isRouteActive(location.pathname, '/dashboard', { exact: true });
  const activePrimaryItem = primaryNavItems.find((item) => {
    if (item.id === 'home') return isHomeRoute;
    return isActive(item.to);
  });
  const isMoreActive = !activePrimaryItem;

  const handleEnvironmentSwitch = async (env: 'okedi' | 'yuki' | 'amara') => {
    if (!user || isSwitching) return;
    try {
      await switchEnvironment(env, { replace: true });
      setShowMore(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to switch environment');
    }
  };

  return (
    <>
      <nav
        aria-label="Mobile top navigation"
        data-environment={currentEnvironment ?? 'home'}
        className="fixed left-0 right-0 top-0 z-50 border-b border-border bg-background/95 pt-[env(safe-area-inset-top)] shadow-sm backdrop-blur-xl md:hidden"
      >
        <div className="flex h-14 items-center justify-between gap-2 px-3">
          <div className="flex min-w-0 items-center gap-2">
            <Link
              to="/dashboard"
              aria-label="Mtaa Home"
              className="shrink-0 text-sm font-bold tracking-wide text-foreground"
            >
              MTAA
            </Link>
            {user && isDaoContextRelevant && <DaoContextSelector compact />}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <NotificationCenter
              trigger={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="Notifications"
                  className="min-h-11 min-w-11"
                >
                  <Bell className="h-5 w-5" aria-hidden="true" />
                </Button>
              }
            />
            {topNavItems.map((item) => {
              const Icon = item.icon;
              const itemIsActive = isActive(item.to);
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  aria-label={item.label}
                  aria-current={itemIsActive ? 'page' : undefined}
                  className={cn(
                    buttonVariants({ variant: 'ghost', size: 'icon' }),
                    'min-h-11 min-w-11',
                    itemIsActive && 'bg-muted text-foreground',
                  )}
                >
                  <Icon className="h-5 w-5" aria-hidden="true" />
                </Link>
              );
            })}
          </div>
        </div>
      </nav>

      <nav
        aria-label="Mobile primary navigation"
        data-environment={currentEnvironment ?? 'home'}
        className="fixed bottom-0 left-0 right-0 z-50 border-t border-border bg-background/95 pb-[env(safe-area-inset-bottom)] shadow-lg backdrop-blur-xl md:hidden"
      >
        <div className="flex items-stretch justify-around gap-1 px-2 pt-1.5">
          {primaryNavItems.map((item) => {
            const Icon = item.icon;
            const itemIsActive = item.id === 'home'
              ? isHomeRoute
              : isActive(item.to);
            return (
              <Link
                key={item.to}
                to={item.to}
                aria-current={itemIsActive ? 'page' : undefined}
                className={cn(
                  buttonVariants({ variant: 'ghost', size: 'sm' }),
                  'flex min-h-12 min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-lg px-1 py-1 text-muted-foreground',
                  itemIsActive && 'bg-environment-muted text-environment',
                )}
              >
                <Icon className="h-5 w-5" aria-hidden="true" />
                <span className="max-w-full truncate text-[11px] font-medium">{item.label}</span>
              </Link>
            );
          })}

          <Sheet open={showMore} onOpenChange={setShowMore}>
            <SheetTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label="More navigation options"
                aria-current={isMoreActive ? 'page' : undefined}
                className={cn(
                  'min-h-12 min-w-0 flex-1 flex-col gap-1 rounded-lg px-1 py-1 text-muted-foreground',
                  (showMore || isMoreActive) && 'bg-environment-muted text-environment',
                )}
              >
                <MoreHorizontal className="h-5 w-5" aria-hidden="true" />
                <span className="text-[11px] font-medium">More</span>
              </Button>
            </SheetTrigger>
            <SheetContent
              side="bottom"
              aria-modal="true"
              data-environment={currentEnvironment ?? 'home'}
              className="mx-auto flex max-h-[85dvh] w-full max-w-3xl flex-col gap-0 overflow-y-auto overscroll-contain rounded-t-2xl px-4 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-5 md:hidden"
            >
              <SheetHeader className="mb-4 pr-8 text-left">
                <SheetTitle>More</SheetTitle>
                <SheetDescription>
                  Environments, account settings, and other Mtaa services.
                </SheetDescription>
              </SheetHeader>

              {user && (
                <section className="border-b border-border pb-4" aria-labelledby="mobile-environments-heading">
                  <h3
                    id="mobile-environments-heading"
                    className="mb-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground"
                  >
                    Environments
                  </h3>
                  <div className="grid grid-cols-4 gap-2">
                    <Link
                      to="/dashboard"
                      aria-current={isHomeRoute ? 'page' : undefined}
                      onClick={() => setShowMore(false)}
                      className={cn(
                        buttonVariants({
                          variant: isHomeRoute ? 'primary' : 'outline',
                          size: 'sm',
                        }),
                        'h-auto min-h-16 flex-col gap-1 px-2 py-2 text-xs',
                      )}
                    >
                      <span aria-hidden="true">🏠</span>
                      <span>Home</span>
                    </Link>
                    {ENVIRONMENT_NAV_ITEMS.map((environment) => {
                      const isSelected = currentEnvironment === environment.id;
                      return (
                        <Button
                          key={environment.id}
                          type="button"
                          variant={isSelected ? 'outline' : 'ghost'}
                          disabled={isSwitching}
                          aria-pressed={isSelected}
                          aria-busy={isSwitching}
                          onClick={() => void handleEnvironmentSwitch(environment.id)}
                          data-environment={environment.id}
                          className={cn(
                            'h-auto min-h-16 flex-col gap-1 px-2 py-2 text-xs',
                            isSelected && 'border-environment-border bg-environment-muted text-environment',
                          )}
                        >
                          <span aria-hidden="true">{environment.icon}</span>
                          <span>{environment.shortLabel}</span>
                        </Button>
                      );
                    })}
                  </div>
                </section>
              )}

              <div className="space-y-5 py-5">
                {moreMenuSections.map((section) => (
                  <section key={section.title} aria-labelledby={`mobile-section-${section.title.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`}>
                    <h3
                      id={`mobile-section-${section.title.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`}
                      className="mb-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground"
                    >
                      {section.title}
                    </h3>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                      {section.items.map((item) => {
                        const Icon = item.icon;
                        const itemIsActive = isActive(item.to);
                        return (
                          <Link
                            key={item.to}
                            to={item.to}
                            aria-current={itemIsActive ? 'page' : undefined}
                            onClick={() => setShowMore(false)}
                            className={cn(
                              buttonVariants({ variant: itemIsActive ? 'outline' : 'ghost', size: 'sm' }),
                              'h-auto min-h-16 w-full flex-col gap-2 whitespace-normal px-2 py-3 text-center',
                              itemIsActive && 'border-environment-border bg-environment-muted text-environment',
                            )}
                          >
                            <Icon className="h-5 w-5 shrink-0" aria-hidden="true" />
                            <span className="text-xs leading-tight">{item.label}</span>
                          </Link>
                        );
                      })}
                    </div>
                  </section>
                ))}
              </div>
            </SheetContent>
          </Sheet>
        </div>
      </nav>
    </>
  );
}
