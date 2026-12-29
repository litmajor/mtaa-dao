import {
  Activity,
  Award,
  BarChart3,
  Building2,
  CreditCard,
  FileText,
  Gift,
  Home,
  Layers,
  Lock,
  Receipt,
  Repeat,
  Settings,
  Shield,
  Shuffle,
  Target,
  TrendingUp,
  User,
  Users,
  Vault,
  Wallet,
  Zap,
} from 'lucide-react';
import type { ComponentType } from 'react';
import { buildEnvironmentUrl, type MtaaEnvironment } from '@/utils/environmentRoutes';

export type NavIconComponent = ComponentType<{ className?: string }>;

export interface MainNavItem {
  id: 'home' | 'finance' | 'dao' | 'account';
  label: string;
  icon: NavIconComponent;
  href: string;
  matchPrefixes: readonly string[];
  description: string;
}

export interface EnvironmentNavItem {
  id: MtaaEnvironment;
  label: string;
  shortLabel: string;
  icon: string;
  href: string;
  description: string;
}

export interface MobileNavItem {
  to: string;
  label: string;
  shortLabel?: string;
  icon: NavIconComponent;
  badge?: number;
  action?: string;
  id?: 'home' | 'wallet' | 'activity' | 'community';
}

export interface MobileMenuSection {
  title: string;
  requiresAdmin?: boolean;
  items: MobileNavItem[];
}

export const MAIN_NAV_ITEMS: readonly MainNavItem[] = [
  {
    id: 'home',
    label: 'Home',
    icon: Home,
    href: buildEnvironmentUrl('home'),
    matchPrefixes: ['/dashboard', '/unified-dashboard', '/activity'],
    description: 'Dashboard & overview',
  },
  {
    id: 'finance',
    label: 'Wallet',
    icon: Wallet,
    href: '/wallet',
    matchPrefixes: [
      '/wallet',
      '/vault',
      '/vaults',
      '/my-vaults',
      '/vault-dashboard',
      '/vault-overview',
      '/create-vault',
      '/staking',
      '/trading',
      '/escrow',
      '/cross-chain',
      '/investment-pools',
    ],
    description: 'Personal wallet and financial services',
  },
  {
    id: 'dao',
    label: 'Community',
    icon: Building2,
    href: '/daos',
    matchPrefixes: ['/daos', '/dao', '/proposals', '/create-dao', '/governance'],
    description: 'DAO discovery and governance',
  },
  {
    id: 'account',
    label: 'Account',
    icon: User,
    href: '/settings',
    matchPrefixes: [
      '/settings',
      '/profile',
      '/account',
      '/session-settings',
      '/notifications',
      '/billing',
      '/subscription',
    ],
    description: 'Settings & profile',
  },
] as const;

export const ENVIRONMENT_NAV_ITEMS: readonly EnvironmentNavItem[] = [
  {
    id: 'okedi',
    label: 'OKEDI',
    shortLabel: 'Okedi',
    icon: '🎤',
    href: buildEnvironmentUrl('okedi'),
    description: 'Community & DAO governance',
  },
  {
    id: 'yuki',
    label: 'YUKI',
    shortLabel: 'Yuki',
    icon: '🛠️',
    href: buildEnvironmentUrl('yuki'),
    description: 'Trading & DeFi',
  },
  {
    id: 'amara',
    label: 'AMARA',
    shortLabel: 'Amara',
    icon: '💰',
    href: buildEnvironmentUrl('amara'),
    description: 'Portfolio & risk',
  },
] as const;

export const MOBILE_PRIMARY_NAV_ITEMS: readonly MobileNavItem[] = [
  { id: 'home', to: buildEnvironmentUrl('home'), label: 'Home', icon: Home },
  { id: 'wallet', to: '/wallet', label: 'Wallet', icon: Wallet },
  { id: 'activity', to: '/activity', label: 'Activity', icon: Activity },
  { id: 'community', to: '/daos', label: 'Community', icon: Building2 },
] as const;

export const MOBILE_TOP_NAV_ITEMS: readonly MobileNavItem[] = [
  { to: '/profile', label: 'Profile', icon: User },
] as const;

const BASE_MORE_MENU_SECTIONS: readonly MobileMenuSection[] = [
  {
    title: 'Payments & Shared Finance',
    items: [
      { to: '/payment-requests', label: 'Payment Requests', icon: Receipt },
      { to: '/wallet/bill-split', label: 'Bill Split', icon: CreditCard },
      { to: '/wallet/recurring-payments', label: 'Recurring Payments', icon: Repeat },
    ],
  },
  {
    title: 'Trading',
    items: [
      { to: '/trading', label: 'Trading Hub', icon: TrendingUp },
      { to: '/defi-dex', label: 'DeFi DEX', icon: TrendingUp },
      { to: '/exchange-markets', label: 'Exchange', icon: Zap },
    ],
  },
  {
    title: 'Morio AI',
    items: [{ to: '/morio-hub', label: 'Morio AI', icon: Zap }],
  },
  {
    title: 'Cross-Chain',
    items: [
      { to: '/cross-chain', label: 'Cross-Chain Hub', icon: Shuffle },
      { to: '/cross-chain/bridge', label: 'Bridge', icon: Shuffle },
      { to: '/cross-chain/swap', label: 'Swap', icon: Shuffle },
    ],
  },
  {
    title: 'Escrow & Security',
    items: [
      { to: '/escrow', label: 'Escrow', icon: Lock },
      { to: '/escrow-analytics', label: 'Analytics', icon: BarChart3 },
    ],
  },
  {
    title: 'Treasury & Governance',
    items: [
      { to: '/treasury-intelligence', label: 'Treasury Intel', icon: BarChart3 },
      { to: '/proposals', label: 'Proposals', icon: FileText },
    ],
  },
  {
    title: 'Monitoring & Sync',
    requiresAdmin: true,
    items: [
      { to: '/synchronizer', label: 'Synchronizer', icon: Shuffle },
      { to: '/defender', label: 'Defender', icon: Shield },
      { to: '/analyzer', label: 'Analyzer', icon: BarChart3 },
    ],
  },
  {
    title: 'Investment & Finance',
    items: [
      { to: '/vault-dashboard', label: 'Vaults', icon: Vault },
      { to: '/maonovault-dashboard', label: 'MaonoVault', icon: Zap },
      { to: '/investment-pools', label: 'Pools', icon: TrendingUp },
    ],
  },
  {
    title: 'Rewards & Social',
    items: [
      { to: '/my-rewards', label: 'My Rewards', icon: Gift },
      { to: '/referrals', label: 'Referrals', icon: Users },
      { to: '/leaderboard', label: 'Leaderboard', icon: Award },
      { to: '/reputation-dashboard', label: 'Reputation', icon: Shield },
      { to: '/achievements', label: 'Achievements', icon: Award },
    ],
  },
  {
    title: 'Analytics & Insights',
    items: [
      { to: '/analytics-dashboard', label: 'Analytics', icon: BarChart3 },
      { to: '/unified-dashboard', label: 'Unified', icon: BarChart3 },
      { to: '/revenue-dashboard', label: 'Revenue', icon: TrendingUp },
    ],
  },
  {
    title: 'Community & Support',
    items: [
      { to: '/elders', label: 'Elders', icon: Users },
      { to: '/events', label: 'Events', icon: Layers },
      { to: '/faq', label: 'FAQ', icon: FileText },
      { to: '/support', label: 'Support', icon: Shield },
      { to: '/tasks', label: 'Tasks', icon: Target },
    ],
  },
  {
    title: 'Account',
    items: [
      { to: '/settings', label: 'Settings', icon: Settings },
      { to: '/session-settings', label: 'Security & Sessions', icon: Shield },
      { to: '/profile', label: 'Profile', icon: Users },
    ],
  },
];

export function getMoreMenuSections(isAdmin: boolean): MobileMenuSection[] {
  return BASE_MORE_MENU_SECTIONS.filter((section) => !section.requiresAdmin || isAdmin).map(
    (section) => ({
      ...section,
      items: [...section.items],
    }),
  );
}
