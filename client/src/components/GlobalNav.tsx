import { Link, useLocation } from "react-router-dom";
import { Button, buttonVariants } from "@/components/ui/button";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Moon, Sun, Settings, LogOut, User, ChevronDown, Check, History } from "lucide-react";
import { useAuth } from '@/hooks/useAuth';
import { isAnyRouteActive } from '@/utils/navActive';
import { useEffect, useRef } from "react";
import { useTheme } from "@/components/theme-provider";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { DaoContextSelector } from "./DaoContextSelector";
import NotificationCenter from "./NotificationCenter";
import { AnimatedLogo } from "@/components/ui/logo";
import MorioHeaderButton from "./MorioHeaderButton";
import { useActiveSubprofile, useEnvironmentSwitch } from "@/contexts/persona-context";
import { resolveEnvironmentRoute } from "@/utils/environmentRoutes";
import { ENVIRONMENT_NAV_ITEMS, MAIN_NAV_ITEMS } from "@/config/navigationRegistry";
import { toast } from "sonner";

export default function GlobalNav() {
  const { user, logout } = useAuth();
  const location = useLocation();
  const { theme, toggleTheme } = useTheme();
  const profileTriggerRef = useRef<HTMLButtonElement>(null);
  const activeSubprofile = useActiveSubprofile();
  const { switchEnvironment, isSwitching: profileSwitching } = useEnvironmentSwitch();
  const resolvedRoute = resolveEnvironmentRoute(location.pathname, location.search);
  const currentEnvironment =
    resolvedRoute.kind === "environment" ? resolvedRoute.environment : null;

  useEffect(() => {
    document.documentElement.dataset.environment = currentEnvironment ?? 'home';
  }, [currentEnvironment]);

  // Profile definitions for switching (sourced from shared navigationRegistry)
  const profileOptions = ENVIRONMENT_NAV_ITEMS;

  // Logout goes through the single auth store: it calls the API, clears the cached session,
  // broadcasts to other tabs and redirects to /login. (Previously this only hit the API and left the
  // cached user in place, so the nav and route guards still believed the user was signed in.)
  function handleLogout() {
    logout();
  }

  const handlePersonaQuickSwitch = async (subprofile: 'okedi' | 'yuki' | 'amara') => {
    if (!user || profileSwitching) return;
    try {
      await switchEnvironment(subprofile, { replace: true });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to switch persona');
    }
  };

  // Each top-level item owns a set of route prefixes so sub-routes keep it highlighted.
  const isActive = (matchPrefixes: readonly string[]) => isAnyRouteActive(location.pathname, matchPrefixes);
  const isDaoContextRelevant =
    (resolvedRoute.kind === 'environment' && resolvedRoute.environment === 'okedi')
    || MAIN_NAV_ITEMS.some(
      (item) => item.id === 'dao' && isActive(item.matchPrefixes),
    );

  // Determine Morio context based on current page
  const getMorioContext = (): 'account' | 'finance' | 'daos' | 'dashboard' | 'settings' => {
    if (location.pathname.startsWith('/wallet') || location.pathname.startsWith('/vault') || location.pathname.startsWith('/trading')) {
      return 'finance';
    }
    if (location.pathname.startsWith('/daos') || location.pathname.startsWith('/proposals')) {
      return 'daos';
    }
    if (location.pathname.startsWith('/settings')) {
      return 'settings';
    }
    if (location.pathname.startsWith('/profile')) {
      return 'account';
    }
    return 'dashboard';
  };

  // Shared primary navigation items (sourced from navigationRegistry)
  const mainNavItems = MAIN_NAV_ITEMS;
  const selectedEnvironmentOption = profileOptions.find(
    (profile) => profile.id === (currentEnvironment ?? activeSubprofile),
  );

  return (
    <nav
      aria-label="Global navigation"
      data-environment={currentEnvironment ?? 'home'}
      className="hidden h-16 md:block sticky top-0 z-40 border-b border-border bg-background/95 backdrop-blur-sm transition-colors"
    >
      <div className="mx-auto max-w-screen-2xl px-4 sm:px-6 lg:px-8">
        <div className="flex h-full min-w-0 items-center justify-between gap-1 xl:gap-3">
          {/* Logo */}
          <div className="shrink-0">
            <Link to="/dashboard" aria-label="Mtaa Home" className="flex items-center gap-1.5 xl:gap-2">
              <AnimatedLogo className="h-6 w-6 xl:h-8 xl:w-8" />
              <span className="hidden text-base font-bold text-foreground sm:inline xl:text-lg">MTAA</span>
            </Link>
          </div>

          <div className="flex min-w-0 shrink items-center gap-0.5 xl:gap-1.5">
            {mainNavItems.map((item) => {
              const IconComponent = item.icon;
              const active = isActive(item.matchPrefixes);

              return (
                <Tooltip key={item.id}>
                  <TooltipTrigger asChild>
                    <Link
                      to={item.href}
                      aria-label={item.label}
                      aria-current={active ? "page" : undefined}
                      className={buttonVariants({
                        variant: active ? "primary" : "ghost",
                        size: "sm",
                        className: active
                          ? "gap-1 whitespace-nowrap px-2 text-xs xl:gap-2 xl:px-3 xl:text-sm"
                          : "gap-1 whitespace-nowrap px-2 text-xs text-muted-foreground hover:text-foreground hover:bg-muted xl:gap-2 xl:px-3 xl:text-sm",
                      })}
                    >
                      <IconComponent className="h-4 w-4" aria-hidden="true" />
                      <span className="hidden lg:inline">{item.label}</span>
                    </Link>
                  </TooltipTrigger>
                  <TooltipContent side="bottom" className="text-xs">
                    {item.description}
                  </TooltipContent>
                </Tooltip>
              );
            })}
            {user && isDaoContextRelevant && <DaoContextSelector compact />}
          </div>

          {/* Utility controls: Morio, theme, notifications, environments and account access */}
          <div className="ml-auto flex shrink-0 items-center gap-1 xl:gap-2 2xl:gap-3">
            {/* Morio Header Button */}
            <MorioHeaderButton context={getMorioContext()} />
            
            {/* Theme toggle */}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={toggleTheme}
                  aria-label="Toggle theme"
                  className="text-muted-foreground hover:text-foreground"
                >
                  {theme === "dark" ? (
                    <Sun className="h-4 w-4" />
                  ) : (
                    <Moon className="h-4 w-4" />
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom" className="text-xs">
                Toggle theme
              </TooltipContent>
            </Tooltip>

            {/* Notifications */}
            <NotificationCenter />

            {user && (
              <div className="2xl:hidden">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant={selectedEnvironmentOption ? "outline" : "ghost"}
                      size="sm"
                      disabled={profileSwitching}
                      data-environment={selectedEnvironmentOption?.id ?? "home"}
                      aria-label={
                        selectedEnvironmentOption
                          ? `Switch environment, current: ${selectedEnvironmentOption.shortLabel}`
                          : "Choose environment"
                      }
                      className={
                        selectedEnvironmentOption
                          ? "gap-1 border-environment-border bg-environment-muted px-2 text-environment"
                          : "gap-1 px-2 text-muted-foreground"
                      }
                    >
                      <span aria-hidden="true">{selectedEnvironmentOption?.icon ?? "🌐"}</span>
                      <span>{selectedEnvironmentOption?.shortLabel ?? "Environment"}</span>
                      <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {profileOptions.map((profile) => {
                      const isSelected = selectedEnvironmentOption?.id === profile.id;
                      return (
                        <DropdownMenuItem
                          key={profile.id}
                          disabled={profileSwitching}
                          onSelect={() => void handlePersonaQuickSwitch(profile.id)}
                        >
                          <span aria-hidden="true">{profile.icon}</span>
                          <span>{profile.shortLabel}</span>
                          {isSelected && <Check className="ml-auto h-4 w-4" aria-hidden="true" />}
                        </DropdownMenuItem>
                      );
                    })}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            )}

            {/* Expanded environment shortcuts are reserved for wide desktop layouts. */}
            {user && <div className="hidden 2xl:flex gap-1 items-center px-2 py-1 rounded-lg border border-border bg-muted/60">
              {profileOptions.map((profile) => {
                const isSelected = selectedEnvironmentOption?.id === profile.id;
                return (
                <Tooltip key={profile.id}>
                  <TooltipTrigger asChild>
                    <Button
                      variant={isSelected ? "primary" : "ghost"}
                      size="sm"
                      onClick={() => handlePersonaQuickSwitch(profile.id as 'okedi' | 'yuki' | 'amara')}
                      disabled={profileSwitching}
                      data-environment={profile.id}
                      aria-label={`Switch to ${profile.shortLabel}`}
                      aria-pressed={isSelected}
                      className={
                        isSelected
                          ? "gap-1 text-xs border border-environment-border bg-environment-muted text-environment"
                          : "gap-1 text-xs"
                      }
                    >
                      <span className="text-sm">{profile.icon}</span>
                      <span className="hidden xl:inline font-medium">{profile.label}</span>
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom" className="text-xs">
                    Switch to {profile.label}
                  </TooltipContent>
                </Tooltip>
                );
              })}
            </div>}

            {/* Activity shortcut next to Profile */}
            {user && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Link
                    to="/activity"
                    aria-label="Activity history"
                    className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                  >
                    <History className="h-4 w-4" aria-hidden="true" />
                  </Link>
                </TooltipTrigger>
                <TooltipContent side="bottom" className="text-xs">
                  Activity History
                </TooltipContent>
              </Tooltip>
            )}

            {/* Profile and account actions */}
            {user && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    ref={profileTriggerRef}
                    type="button"
                    aria-label="User profile menu"
                    className="flex items-center gap-2 rounded-lg p-1 transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                  >
                    <Avatar className="h-8 w-8">
                      <AvatarImage
                        src={(user as any)?.profilePicture || (user as any)?.profileImageUrl || (user as any)?.avatar || undefined}
                        alt={(user as any)?.username || (user as any)?.firstName || (user as any)?.email || "User"}
                      />
                      <AvatarFallback className="bg-primary text-primary-foreground text-xs">
                        {((user as any)?.username || (user as any)?.firstName || "U").toString().substring(0, 2).toUpperCase()}
                      </AvatarFallback>
                    </Avatar>
                    <span className="hidden 2xl:inline max-w-[100px] truncate text-sm font-medium text-foreground">
                      {(user as any)?.username || `${(user as any)?.firstName || ''} ${(user as any)?.lastName || ''}`.trim() || (user as any)?.email || "User"}
                    </span>
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  className="w-48"
                  onEscapeKeyDown={() => {
                    window.setTimeout(() => profileTriggerRef.current?.focus(), 0);
                  }}
                >
                  <DropdownMenuItem asChild>
                    <Link to="/profile">
                      <User className="h-4 w-4" aria-hidden="true" />
                      My Profile
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link to="/settings">
                      <Settings className="h-4 w-4" aria-hidden="true" />
                      Settings
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={handleLogout} className="text-destructive focus:text-destructive">
                    <LogOut className="h-4 w-4" aria-hidden="true" />
                    Logout
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </div>
      </div>
    </nav>
  );
}
