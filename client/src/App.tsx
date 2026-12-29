import React, { lazy, Suspense, useEffect } from 'react';
import { HelmetProvider } from 'react-helmet-async';
import { Route, Routes, Navigate, Outlet, useParams, useLocation } from 'react-router-dom';
import { Helmet } from 'react-helmet-async';
import { useAuth, isAdminUser } from '@/hooks/useAuth';
import { PageLoading } from './components/ui/page-loading';
import { SkipLink } from './components/ui/skip-link';
import { ThemeProvider } from "./components/theme-provider";
import { TooltipProvider } from "./components/ui/tooltip";
import { MorioProvider } from "@/components/MorioProvider";
import { AuthProvider } from './contexts/auth-context';
import { NavigationProvider } from './contexts/navigation-context';
import { PersonaProvider } from './contexts/persona-context';
import { DaoProvider } from './contexts/dao-context';
import MorioFloatingChat from './components/MorioFloatingChat';
import { AlertToastManager } from './components/notifications/AlertToastManager';
import { ServiceFeatureGate } from './components/ServiceFeatureGate';
import { Toaster } from 'sonner';
// Register workspace panels (core + Yuki/Amara) on app startup
import '../../core/workspace/registerPanels';
import '../../core/workspace/registerYukiAmaraPanels';

// Lazy load heavy components that are only shown to authenticated users
// WEEK 1 UPDATE: Use new GlobalNav instead of Navigation
const GlobalNav = lazy(() => import('./components/GlobalNav'));
const MobileNav = lazy(() => import('./components/mobile-nav').then(m => ({ default: m.MobileNav })));
const AnnouncementsBanner = lazy(() => import('./components/AnnouncementsBanner'));
import Register1Raw from './components/register1';
const Register1 = Register1Raw as React.ComponentType<{ adminMode?: boolean }>;

// Lazy load heavy pages
const CreateDaoLazy = lazy(() => import('./pages/create-dao'));
// WEEK 1 UPDATE: Use new PersonalizedDashboard
const PersonalizedDashboardLazy = lazy(() => import('./components/dashboard/PersonalizedDashboard').then(m => ({ default: (m as any).PersonalizedDashboard || (m as any).default })));
const ProposalsLazy = lazy(() => import('./pages/proposals'));
const ProposalDetailLazy = lazy(() => import('./pages/proposal-detail'));
const VaultLazy = lazy(() => import('./pages/vault'));
const VaultDashboardLazy = lazy(() => import('./pages/vault-dashboard')); // Assuming this is the correct component
const VaultOverviewLazy = lazy(() => import('./pages/vault-overview'));
const CreateVaultLazy = lazy(() => import('./pages/create-vault'));
const KYCLazy = lazy(() => import('./pages/kyc'));
const ProfileLazy = lazy(() => import('./pages/profile'));
const DAOsLazy = lazy(() => import('./pages/daos'));
// Wallet page: lazy-load to enable code-splitting
const ReferralsLazy = lazy(() => import('./pages/referrals'));
const MorioDemoLazy = lazy(() => import('./pages/MorioDemo'));


const WalletLazy = lazy(() => import('./pages/wallet'));
const MaonoVaultLandingLazy = lazy(() => import('./pages/maonovault-landing'));
const MaonoVaultWeb3PageLazy = lazy(() => import('./pages/maonovault-web3'));
const SettingsLazy = lazy(() => import('./pages/SettingsPage'));
const AnalyticsPageLazy = lazy(() => import('./pages/AnalyticsPage'));
const TaskBountyBoardPageLazy = lazy(() => import('./pages/TaskBountyBoardPage'));
const RewardsHubLazy = lazy(() => import('./pages/RewardsHub'));
const MyRewardsLazy = lazy(() => import('./pages/my-rewards'));
const TradingPageLazy = lazy(() => import('./pages/trading'));
const YukiDashboardPageLazy = lazy(() => import('./pages/YukiDashboard'));
const StrategyDetailLazy = lazy(() => import('./components/trading/StrategyDetail'));
// Visual Strategy Builder (heavy) — load only on demand
const VisualStrategyBuilderLazy = lazy(() => import('./components/trading/VisualStrategyBuilder'));
const OpportunitiesPageLazy = lazy(() => import('./pages/opportunities'));
const UserManagementLazy = lazy(() => import('./pages/admin/UserManagement'));
const DaoModerationLazy = lazy(() => import('./pages/admin/DaoModeration'));
const SystemSettingsLazy = lazy(() => import('./pages/admin/SystemSettings'));
const SecurityAuditLazy = lazy(() => import('./pages/admin/SecurityAudit'));
const AnnouncementsManagementLazy = lazy(() => import('./pages/admin/AnnouncementsManagement'));
const PoolManagementLazy = lazy(() => import('./pages/admin/PoolManagement'));
const InvestmentPoolsLazy = lazy(() => import('./pages/investment-pools'));
const InvestmentPoolDetailLazy = lazy(() => import('./pages/investment-pool-detail'));
// Import new page components for Investment Pools
const PoolDiscovery = lazy(() => import('./pages/pool-discovery'));
const ExchangeMarketsLazy = lazy(() => import('./pages/ExchangeMarkets'));
const DeFiDEXAnalyticsLazy = lazy(() => import('./pages/DeFiDEXAnalytics'));
const EscrowPageLazy = lazy(() => import('./pages/escrow'));
const EscrowAcceptLazy = lazy(() => import('./pages/escrow-accept'));

// New Week 2 Admin Pages
const AdminLayoutLazy = lazy(() => import('./pages/admin/AdminLayout'));
const AdminAnalyticsLazy = lazy(() => import('./pages/admin/AnalyticsPage'));
const AdminSettingsLazy = lazy(() => import('./pages/admin/SettingsPage'));
const AdminUsersLazy = lazy(() => import('./pages/admin/UsersPage'));
const AdminBetaAccessLazy = lazy(() => import('./pages/admin/BetaAccessPage'));
const AdminDAOsLazy = lazy(() => import('./pages/admin/DAOsPage'));
const AdminHealthLazy = lazy(() => import('./pages/admin/HealthMonitorPage'));
const AILayerMonitoringLazy = lazy(() => import('./pages/admin/AILayerMonitoring'));

// Admin Monitoring Pages - New Phase
const AdminDashboardOverviewLazy = lazy(() => import('./pages/admin/AdminDashboardOverview'));
const AdminDeFiMonitoringLazy = lazy(() => import('./pages/admin/AdminDeFiMonitoring'));
const AdminCeFiMonitoringLazy = lazy(() => import('./pages/admin/AdminCeFiMonitoring'));
const AdminHealthMonitoringLazy = lazy(() => import('./pages/admin/AdminHealthMonitoring'));
const AdminLiquidityMonitoringLazy = lazy(() => import('./pages/admin/AdminLiquidityMonitoring'));
const AdminRevenueTrackingLazy = lazy(() => import('./pages/admin/AdminRevenueTracking'));
const AdminPaymentProvidersLazy = lazy(() => import('./pages/admin/AdminPaymentProviders'));
const AdminAgentMonitoringLazy = lazy(() => import('./pages/admin/AdminAgentMonitoring'));
const AdminMonitoringHubLazy = lazy(() => import('./pages/admin/AdminMonitoringHub'));

// Admin Additional Monitoring Pages - Phase 2
const AdminPlatformGrowthLazy = lazy(() => import('./pages/admin/AdminPlatformGrowth'));
const AdminAPIUsageLazy = lazy(() => import('./pages/admin/AdminAPIUsage'));
const AdminTokenomicsLazy = lazy(() => import('./pages/admin/AdminTokenomics'));
const AdminSupportTicketsLazy = lazy(() => import('./pages/admin/AdminSupportTickets'));

// Admin Community & Engagement Pages - Phase 3
const AdminReferralsLazy = lazy(() => import('./pages/admin/AdminReferrals'));
const AdminLeaderboardLazy = lazy(() => import('./pages/admin/AdminLeaderboard'));
const AdminRewardsLazy = lazy(() => import('./pages/admin/AdminRewards'));
const AdminAchievementsLazy = lazy(() => import('./pages/admin/AdminAchievements'));
const AdminAnnouncementsLazy = lazy(() => import('./pages/admin/AdminAnnouncements'));
const AdminDAOAnalyticsLazy = lazy(() => import('./pages/admin/AdminDAOAnalytics'));


// Non-lazy (lighter) pages — only truly tiny shell pages remain static
import Landing from './pages/landing';
import NotFound from './pages/not-found';

// Auth pages: lazy-loaded (Login/Register pull in lucide-react, zod, react-hook-form)
const LoginLazy = lazy(() => import('./pages/login'));
const RegisterLazy = lazy(() => import('./pages/register'));
const ForgotPasswordLazy = lazy(() => import('./pages/forgot-password'));
const ResetPasswordLazy = lazy(() => import('./pages/reset-password'));

// Code-split heavy components (previously static — now lazy-loaded)
const WalletDashboardLazy = lazy(() => import('./components/WalletDashboard'));
const BatchTransferLazy = lazy(() => import('./components/batch-transfer'));
const MultisigLazy = lazy(() => import('./components/multisig'));
const DaoTreasuryLazy = lazy(() => import('./components/dao-treasury'));
const ArchitectSetupPageLazy = lazy(() => import('./pages/architect-setup'));
const PricingPageLazy = lazy(() => import('./pages/pricing'));
const SubscriptionPageLazy = lazy(() => import('./pages/subscription'));
const TransactionLimitsPageLazy = lazy(() => import('./pages/transaction-limits'));
const AdminBillingDashboardLazy = lazy(() => import('./pages/AdminBillingDashboard'));
const AdminValuationAssetsLazy = lazy(() => import('./pages/admin/ValuationAssetsPage'));
const ReputationLeaderboardLazy = lazy(() => import('./pages/ReputationLeaderboard'));
const ReputationDashboardLazy = lazy(() => import('./pages/ReputationDashboard'));
const DaoSettingsLazy = lazy(() => import('./pages/DaoSettings'));
const SuperUserDashboardLazy = lazy(() => import('./components/SuperUserDashboard'));
const PaymentReconciliationLazy = lazy(() => import('./pages/PaymentReconciliation'));
const MiniPayDemoLazy = lazy(() => import('./pages/MiniPayDemo'));
const SuccessStoriesLazy = lazy(() => import('./pages/success-stories'));
const WalletSetupPageLazy = lazy(() => import('./pages/wallet-setup'));
const SubprofileSelectionPageLazy = lazy(() => import('./pages/subprofile-selection'));

// DAO sub-pages
const DaoTreasuryOverviewLazy = lazy(() => import('./pages/dao/dao_treasury_overview'));
const ContributorListLazy = lazy(() => import('./pages/dao/contributor_list'));
const CommunityVaultAnalyticsLazy = lazy(() => import('./pages/dao/community_vault_analytics'));
const DisbursementsLazy = lazy(() => import('./pages/dao/disbursements'));
const TreasuryLazy = lazy(() => import('./pages/dao/treasury'));

// Payment pages
// Checkout and Subscribe are lazy-loaded later; remove unused static imports

// Cross-chain integration (lazy-loaded)
const CrossChainHubLazy = lazy(() => import('./pages/CrossChainHub'));
const CrossChainBridgePageLazy = lazy(() => import('./pages/CrossChainBridgePage'));
const CrossChainSwapPageLazy = lazy(() => import('./pages/CrossChainSwapPage'));
const NFTMarketplaceLazy = lazy(() => import('./pages/NFTMarketplace'));

// Subscription Management
const SubscriptionManagementLazy = lazy(() => import('./pages/SubscriptionManagement'));

// MaonoVault Management (lazy)
const MaonoVaultManagementLazy = lazy(() => import('@/pages/MaonoVaultManagement'));

// Vault & Staking Components (NEW - Session Complete)
const VaultListPageLazy = lazy(() => import('./components/vaults/VaultListPage'));
const VaultDetailPageLazy = lazy(() => import('./components/vaults/VaultDetailPage'));
const MyVaultsPageLazy = lazy(() => import('./components/vaults/MyVaultsPage'));
const StakingComponentLazy = lazy(() => import('./components/staking/StakingComponent'));

// Import new page components
const BlogPage = lazy(() => import('./pages/blog'));
const BlogPostPage = lazy(() => import('./pages/blog-post'));
const FAQCenter = lazy(() => import('./pages/faq-center'));
const SupportPage = lazy(() => import('./pages/support'));
const SubmitSuccessStory = lazy(() => import('./pages/success-stories/submit'));

// Additional missing pages
const AdminLoginLazy = lazy(() => import('./pages/admin-login'));
const AdminRegisterLazy = lazy(() => import('./pages/admin-register'));
const SessionSettingsLazy = lazy(() => import('./pages/session-settings'));
const AchievementSystemPageLazy = lazy(() => import('./pages/AchievementSystemPage'));
const AnalyzerDashboardLazy = lazy(() => import('./pages/AnalyzerDashboard'));
const DefenderMonitorLazy = lazy(() => import('./pages/DefenderMonitor'));
const EldersPageLazy = lazy(() => import('./pages/EldersPage'));
const EventsPageLazy = lazy(() => import('./pages/events'));
const MaonoVaultDashboardLazy = lazy(() => import('./pages/maonovault-dashboard'));
const EscrowAnalyticsLazy = lazy(() => import('./pages/escrow-analytics').then(m => ({ default: (m as any).EscrowAnalyticsDashboard || (m as any).default })));
const EscrowDetailLazy = lazy(() => import('./pages/escrow-detail'));
const BillSplitPageLazy = lazy(() => import('./pages/bill-split'));
const RecurringPaymentsPageLazy = lazy(() => import('./pages/recurring-payments'));
const SynchronizerMonitorLazy = lazy(() => import('./pages/SynchronizerMonitor'));
const TreasuryIntelligenceLazy = lazy(() => import('./pages/TreasuryIntelligence'));
const UnifiedDashboardLazy = lazy(() => import('./pages/unified-dashboard'));
const RevenueDashboardLazy = lazy(() => import('./pages/RevenueDashboard'));
const CheckoutLazy = lazy(() => import('./pages/Checkout'));
const SubscribeLazy = lazy(() => import('./pages/Subscribe'));
// Additional pages discovered but not yet referenced in routes
const ActivityLazy = lazy(() => import('./pages/activity'));
const AnalyticsDashboardLazy = lazy(() => import('./pages/analytics-dashboard'));
const MorioHubLazy = lazy(() => import('./pages/morio-hub'));
const PaymentRequestsLazy = lazy(() => import('./pages/payment-requests'));
const ProtocolLazy = lazy(() => import('./pages/protocol'));
const VaultSuccessLazy = lazy(() => import('./pages/vault-success'));
const AuditViewerLazy = lazy(() => import('./pages/admin/AuditViewer'));
const RecoveryDashboardLazy = lazy(() => import('./pages/admin/RecoveryDashboard'));
const SecuritySettingsLazy = lazy(() => import('./pages/admin/SecuritySettings'));
const VaultAnalyticsDashboardLazy = lazy(() => import('./pages/analytics/vault_analytics_dashboard'));
const DaoMembersLazy = lazy(() => import('./pages/dao/[id]/members'));
const DaoOverviewLazy = lazy(() => import('./pages/dao/[id]/overview'));
const DaoIdTreasuryLazy = lazy(() => import('./pages/dao/[id]/treasury'));
const DaoContributionsLazy = lazy(() => import('./pages/dao/[id]/contributions'));
const DaoGovernanceLazy = lazy(() => import('./pages/dao/[id]/governance'));
const DaoIdSettingsLazy = lazy(() => import('./pages/dao/[id]/settings'));
const DaoChatLazy = lazy(() => import('./pages/dao/[id]/chat'));
const DaoCheckoutLazy = lazy(() => import('./pages/dao/[id]/checkout'));
const DaoSubscriptionLazy = lazy(() => import('./pages/dao/[id]/subscription'));
const DaoRulesLazy = lazy(() => import('./pages/dao/[id]/rules'));
const InviteTokenLazy = lazy(() => import('./pages/invite/[token]'));
// Additional new pages (stubs) — heavy or missing pages to be code-split
const ApiKeysLazy = lazy(() => import('./pages/api-keys'));
const DeveloperConsoleLazy = lazy(() => import('./pages/developer-console'));
const WalletIntegrationsLazy = lazy(() => import('./pages/wallet-integrations'));
const OnboardingWizardLazy = lazy(() => import('./pages/onboarding'));
const AccountSecurityLazy = lazy(() => import('./pages/account-security'));
const NotificationsSettingsLazy = lazy(() => import('./pages/notifications'));
const SystemStatusLazy = lazy(() => import('./pages/system-status'));
const ChartsHubLazy = lazy(() => import('./pages/charts-hub'));
const StrategyGalleryLazy = lazy(() => import('./pages/strategy-gallery'));
const ApiDocsLazy = lazy(() => import('./pages/api-docs'));
const BillingLazy = lazy(() => import('./pages/billing'));

// Route guards. All of them read the single verified auth store (hooks/useAuth -> /api/auth/user).
// Role/superuser status is NEVER derived from localStorage: any visitor can set arbitrary keys there.
const ProtectedRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { isAuthenticated, isLoading } = useAuth();
  if (isLoading) return <PageLoading message="Verifying authentication..." />;
  if (!isAuthenticated) return <Navigate to="/login" replace />;
  return <>{children}</>;
};

// Mirrors the backend: /api/admin is mounted behind requireRole('super_admin', 'admin').
// Signed-out visitors go to /admin-login (exists); signed-in non-admins go back to /dashboard.
const AdminRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { isAuthenticated, isLoading, user } = useAuth();
  const location = useLocation();
  if (isLoading) return <PageLoading message="Verifying authentication..." />;
  if (!isAuthenticated) return <Navigate to="/admin-login" replace state={{ from: location.pathname }} />;
  if (!isAdminUser(user)) return <Navigate to="/dashboard" replace />;
  return <>{children}</>;
};

// Legacy /superuser dashboard. Same verified-role check as AdminRoute (it previously also accepted
// admin), minus the spoofable localStorage bypass and the dead /superuser-login redirect.
const SuperuserRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => <AdminRoute>{children}</AdminRoute>;

const PublicRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { isAuthenticated } = useAuth();
  if (isAuthenticated) return <Navigate to="/dashboard" />;
  return <>{children}</>;
};

// Optional: Add a layout for nested routes if needed (e.g., for /dao)
const DaoLayout = () => <Outlet />; // Can add shared UI here
const WalletLayout = () => <Outlet />;

function App() {
  // 🔐 Security: Clear old auth tokens from localStorage/sessionStorage on app startup
  // These should only be stored in httpOnly cookies now
  useEffect(() => {
    const keysToRemove = [
      'token',
      'authToken',
      'auth-token',
      'refresh-token',
      'refreshToken',
      'jwtToken',
      'accessToken',
      'user',
      'userId',
      // Client-writable privilege flags / legacy persisted sessions: never trusted, so never kept.
      'superuser',
      'isSuperUser',
      'isAdmin',
      'mtaa_dao_auth_session',
    ];

    keysToRemove.forEach(key => {
      if (localStorage.getItem(key)) {
        localStorage.removeItem(key);
      }
      if (sessionStorage.getItem(key)) {
        sessionStorage.removeItem(key);
      }
    });
  }, []);

  try {
    const { isAuthenticated, user } = useAuth();

    const userId = user?.id || undefined;

    // Wrapper route for `/vaults/:vaultId` to pass the param as a prop
    const VaultDetailRoute: React.FC = () => {
      const { vaultId } = useParams() as { vaultId?: string };
      if (!vaultId) return <PageLoading message="Loading vault..." />;
      return <VaultDetailPageLazy vaultId={vaultId} /> as any;
    };

    // Preserve ?ref=CODE or /r/:code referral attribution and forward to registration
    const JoinReferralRedirect: React.FC = () => {
      const { code } = useParams() as { code?: string };
      const location = useLocation();
      const queryRef = new URLSearchParams(location.search).get('ref');
      const refCode = (code || queryRef || '').trim();
      if (refCode && typeof window !== 'undefined') {
        try {
          sessionStorage.setItem('mtaa_referral_code', refCode);
        } catch {
          // ignore storage errors in restricted contexts
        }
      }
      return (
        <Navigate
          to={refCode ? `/register?ref=${encodeURIComponent(refCode)}` : '/register'}
          replace
        />
      );
    };

    return (
      <NavigationProvider>
        <ThemeProvider>
          <TooltipProvider>
            <PersonaProvider>
              <DaoProvider userId={userId} initialDaoId={user?.currentDaoId}>
              <MorioProvider userId={userId} daoId={user?.currentDaoId}>
                <div className="min-h-screen bg-background text-foreground">
                  {/* Real-time Alert/Toast Manager */}
                  {isAuthenticated && <AlertToastManager />}
                  {/* Global Sonner Toast Notifications */}
                  <Toaster richColors position="top-right" />

                    <Helmet>
                      <title>{isAuthenticated ? "Dashboard | Mtaa DAO" : "Welcome | Mtaa DAO"}</title>
                      <meta name="description" content="Mtaa DAO — decentralized community finance platform" />
                      <meta name="viewport" content="width=device-width, initial-scale=1.0" />
                      <meta name="color-scheme" content="light dark" />
                    </Helmet>

                    <SkipLink />

                    {isAuthenticated && <Suspense fallback={null}><AnnouncementsBanner /></Suspense>}

                    {/* WEEK 1 UPDATE: Use new GlobalNav */}
                    {isAuthenticated && <Suspense fallback={null}><GlobalNav /></Suspense>}

                    <main
                      id="main-content"
                      className={
                        isAuthenticated
                          ? "pt-[calc(3.5rem+env(safe-area-inset-top))] pb-[calc(4.75rem+env(safe-area-inset-bottom))] md:pt-4 md:pb-0"
                          : "w-full"
                      }
                      role="main"
                    >
                      <Routes>
                        {/* Public routes - Authentication & Info Pages */}
                        <Route path="/" element={<PublicRoute><Landing /></PublicRoute>} />
                        <Route path="/maonovault" element={<Suspense fallback={<PageLoading />}><MaonoVaultLandingLazy /></Suspense>} />
                        <Route path="/login" element={<Suspense fallback={<PageLoading message="Loading..." />}><LoginLazy /></Suspense>} />
                        <Route path="/register" element={<Suspense fallback={<PageLoading message="Loading..." />}><RegisterLazy /></Suspense>} />
                        <Route path="/join" element={<JoinReferralRedirect />} />
                        <Route path="/r/:code" element={<JoinReferralRedirect />} />
                        {/* Admin Authentication Routes - Dedicated Admin Pages */}
                        <Route path="/admin-login" element={<Suspense fallback={<PageLoading />}><AdminLoginLazy /></Suspense>} />
                        <Route path="/admin-register" element={<Suspense fallback={<PageLoading />}><AdminRegisterLazy /></Suspense>} />
                        {/* Legacy Superuser Routes - Commented out in favor of dedicated admin pages above */}
                        {/* <Route path="/superuser-login" element={<Register1Raw />} /> */}
                        {/* <Route path="/superuser-register" element={<Register1Raw adminMode={true} />} /> */}
                        <Route path="/forgot-password" element={<Suspense fallback={<PageLoading />}><ForgotPasswordLazy /></Suspense>} />
                        <Route path="/reset-password" element={<Suspense fallback={<PageLoading />}><ResetPasswordLazy /></Suspense>} />
                        <Route path="/pricing" element={<Suspense fallback={<PageLoading />}><PricingPageLazy /></Suspense>} />
                        <Route path="/success-stories" element={<Suspense fallback={<PageLoading />}><SuccessStoriesLazy /></Suspense>} />
                        <Route path="/about" element={
                          <div className="p-8 max-w-4xl mx-auto">
                            <h1 className="text-3xl font-bold mb-6">About Mtaa DAO</h1>
                            <p className="text-gray-600">Building decentralized community governance and finance solutions.</p>
                          </div>
                        } />
                        <Route path="/help" element={
                          <div className="p-8 max-w-4xl mx-auto">
                            <h1 className="text-3xl font-bold mb-6">Help & Support</h1>
                            <p className="text-gray-600">Get help with using Mtaa DAO platform.</p>
                          </div>
                        } />
                        {/* FAQ moved to lazy `FAQCenter` route further down to avoid duplicate routes */}
                        <Route path="/contact" element={
                          <div className="p-8 max-w-4xl mx-auto">
                            <h1 className="text-3xl font-bold mb-6">Contact Us</h1>
                            <p className="text-gray-600">Get in touch with the Mtaa DAO team.</p>
                          </div>
                        } />
                        <Route path="/demo" element={<Navigate to="/morio" replace />} />
                        <Route path="/faq" element={<Suspense fallback={<PageLoading message="Loading FAQ..." />}><FAQCenter /></Suspense>} />
                        <Route path="/terms" element={
                          <div className="p-8 max-w-4xl mx-auto">
                            <h1 className="text-3xl font-bold mb-6">Terms of Service</h1>
                            <p className="text-gray-600">Please review the terms and conditions governing the use of the Mtaa DAO platform.</p>
                          </div>
                        } />
                        <Route path="/privacy" element={
                          <div className="p-8 max-w-4xl mx-auto">
                            <h1 className="text-3xl font-bold mb-6">Privacy Policy</h1>
                            <p className="text-gray-600">Your privacy and non-custodial cryptographic keys are protected by client-side encryption.</p>
                          </div>
                        } />

                        {/* Protected routes */}
                        {/* WEEK 1 UPDATE: Use new PersonalizedDashboard */}
                        <Route path="/dashboard" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><PersonalizedDashboardLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/dashboard/yuki" element={<Navigate to="/yuki-dashboard" replace />} />
                        <Route path="/dashboard/trading" element={<Navigate to="/trading" replace />} />
                        <Route path="/create-dao" element={<ProtectedRoute><Suspense fallback={<PageLoading message="Loading Create DAO..." />}><CreateDaoLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/proposals" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><ProposalsLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/proposals/:id" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><ProposalDetailLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/vault" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><VaultLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/vault-dashboard" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><VaultDashboardLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/vault-overview" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><VaultOverviewLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/create-vault" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><CreateVaultLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/kyc" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><KYCLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/profile" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><ProfileLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/daos" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><DAOsLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/referrals" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><ReferralsLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/settings" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><SettingsLazy /></Suspense></ProtectedRoute>} />
                        {/* Staged / placeholder feature routes (gated behind FEATURE_* flags until backed by live APIs) */}
                        <Route
                          path="/developer/api-keys"
                          element={
                            <ProtectedRoute>
                              <ServiceFeatureGate
                                featureKey="developer.api_keys"
                                title="Developer API Keys"
                                missingReason="API key issuance, scoping, and revocation endpoints are not yet wired."
                              >
                                <Suspense fallback={<PageLoading />}><ApiKeysLazy /></Suspense>
                              </ServiceFeatureGate>
                            </ProtectedRoute>
                          }
                        />
                        <Route
                          path="/developer/console"
                          element={
                            <ProtectedRoute>
                              <ServiceFeatureGate
                                featureKey="developer.console"
                                title="Developer Console"
                                missingReason="Webhook testing and API sandbox tooling are still under development."
                              >
                                <Suspense fallback={<PageLoading />}><DeveloperConsoleLazy /></Suspense>
                              </ServiceFeatureGate>
                            </ProtectedRoute>
                          }
                        />
                        <Route
                          path="/wallet/integrations"
                          element={
                            <ProtectedRoute>
                              <ServiceFeatureGate
                                featureKey="wallet.integrations"
                                title="Wallet Integrations"
                                missingReason="External wallet provider diagnostics and integration controls are not yet wired here."
                                fallbackHref="/wallet"
                                fallbackLabel="Open Wallet"
                              >
                                <Suspense fallback={<PageLoading />}><WalletIntegrationsLazy /></Suspense>
                              </ServiceFeatureGate>
                            </ProtectedRoute>
                          }
                        />
                        <Route
                          path="/onboarding"
                          element={
                            <ServiceFeatureGate
                              featureKey="page.onboarding"
                              title="Guided Onboarding Wizard"
                              missingReason="The standalone multi-step onboarding wizard is still a placeholder. New accounts can sign up directly or browse DAOs."
                              fallbackHref="/daos"
                              fallbackLabel="Browse DAOs"
                            >
                              <Suspense fallback={<PageLoading />}><OnboardingWizardLazy /></Suspense>
                            </ServiceFeatureGate>
                          }
                        />
                        <Route
                          path="/account/security"
                          element={
                            <ProtectedRoute>
                              <ServiceFeatureGate
                                featureKey="account.security_center"
                                title="Account Security Center"
                                missingReason="The standalone security center screen is not yet wired. Active session controls and security settings live in Session Settings."
                                fallbackHref="/session-settings"
                                fallbackLabel="Open Session Settings"
                              >
                                <Suspense fallback={<PageLoading />}><AccountSecurityLazy /></Suspense>
                              </ServiceFeatureGate>
                            </ProtectedRoute>
                          }
                        />
                        <Route
                          path="/notifications"
                          element={
                            <ProtectedRoute>
                              <ServiceFeatureGate
                                featureKey="profile.notifications_center"
                                title="Notifications & Preferences"
                                missingReason="The dedicated notifications center route is a placeholder. Notification preferences are managed inside Account Settings."
                                fallbackHref="/settings"
                                fallbackLabel="Open Settings"
                              >
                                <Suspense fallback={<PageLoading />}><NotificationsSettingsLazy /></Suspense>
                              </ServiceFeatureGate>
                            </ProtectedRoute>
                          }
                        />
                        <Route
                          path="/status"
                          element={
                            <ServiceFeatureGate
                              featureKey="page.system_status"
                              title="System Status"
                              missingReason="Public service health and incident feed is not yet wired to telemetry."
                              fallbackHref="/help"
                              fallbackLabel="Help & Support"
                            >
                              <Suspense fallback={<PageLoading />}><SystemStatusLazy /></Suspense>
                            </ServiceFeatureGate>
                          }
                        />
                        <Route
                          path="/charts"
                          element={
                            <ProtectedRoute>
                              <ServiceFeatureGate
                                featureKey="analytics.charts_hub"
                                title="Charts & Visualizations"
                                missingReason="The standalone Charts Hub is not yet wired. Live platform and vault analytics are available in Analytics Dashboard."
                                fallbackHref="/analytics-dashboard"
                                fallbackLabel="Open Analytics"
                              >
                                <Suspense fallback={<PageLoading />}><ChartsHubLazy /></Suspense>
                              </ServiceFeatureGate>
                            </ProtectedRoute>
                          }
                        />
                        <Route
                          path="/strategies/gallery"
                          element={
                            <ProtectedRoute>
                              <ServiceFeatureGate
                                featureKey="trading.strategy_gallery"
                                title="Strategy Gallery"
                                missingReason="The strategy template gallery is not yet wired. You can author and test strategies directly in the Visual Strategy Builder."
                                fallbackHref="/builder"
                                fallbackLabel="Open Strategy Builder"
                              >
                                <Suspense fallback={<PageLoading />}><StrategyGalleryLazy /></Suspense>
                              </ServiceFeatureGate>
                            </ProtectedRoute>
                          }
                        />
                        <Route
                          path="/docs/api"
                          element={
                            <ServiceFeatureGate
                              featureKey="developer.api_docs"
                              title="API Documentation"
                              missingReason="Public API documentation portal is still under construction."
                              fallbackHref="/help"
                              fallbackLabel="Help & Support"
                            >
                              <Suspense fallback={<PageLoading />}><ApiDocsLazy /></Suspense>
                            </ServiceFeatureGate>
                          }
                        />
                        <Route
                          path="/billing"
                          element={
                            <ProtectedRoute>
                              <ServiceFeatureGate
                                featureKey="payment.billing_portal"
                                title="Billing & Subscription"
                                missingReason="The standalone billing invoice portal is not yet wired. DAO plan billing is handled under Subscription."
                                fallbackHref="/subscription"
                                fallbackLabel="Manage Subscription"
                              >
                                <Suspense fallback={<PageLoading />}><BillingLazy /></Suspense>
                              </ServiceFeatureGate>
                            </ProtectedRoute>
                          }
                        />
                        <Route path="/session-settings" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><SessionSettingsLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/subscription" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><SubscriptionPageLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/subscription/:daoId" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><SubscriptionManagementLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/transaction-limits" element={<Suspense fallback={<PageLoading />}><TransactionLimitsPageLazy /></Suspense>} />
                        <Route path="/analytics" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><AnalyticsPageLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/opportunities" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><OpportunitiesPageLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/tasks" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><TaskBountyBoardPageLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/rewards" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><RewardsHubLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/my-rewards" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><MyRewardsLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/investment-pools" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><InvestmentPoolsLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/investment-pools/discover" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><PoolDiscovery /></Suspense></ProtectedRoute>} />
                        <Route path="/investment-pools/:id" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><InvestmentPoolDetailLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/escrow" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><EscrowPageLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/escrow/accept/:inviteCode" element={<Suspense fallback={<PageLoading />}><EscrowAcceptLazy /></Suspense>} />
                        <Route path="/nft-marketplace" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><NFTMarketplaceLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/strategy/:id" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><StrategyDetailLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/morio" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><MorioDemoLazy /></Suspense></ProtectedRoute>} />
                        {/* Blog routes */}
                        <Route path="/blog" element={<Suspense fallback={<PageLoading />}><BlogPage /></Suspense>} />
                        <Route path="/blog/:id" element={<Suspense fallback={<PageLoading />}><BlogPostPage /></Suspense>} />
                        <Route path="/faq" element={<Suspense fallback={<PageLoading />}><FAQCenter /></Suspense>} />
                        <Route path="/support" element={<Suspense fallback={<PageLoading />}><SupportPage /></Suspense>} />
                        <Route path="/success-stories/submit" element={<Suspense fallback={<PageLoading />}><SubmitSuccessStory /></Suspense>} />
                        {/* Nested DAO routes */}
                        <Route path="/dao" element={<ProtectedRoute><DaoLayout /></ProtectedRoute>}>
                          {/* /dao has no page of its own; send people to the DAO list */}
                          <Route index element={<Navigate to="/daos" replace />} />
                          {/* Legacy static (non-parameterised) pages. Static segments outrank ":id", so these keep working. */}
                          <Route path="settings" element={<Suspense fallback={<PageLoading />}><DaoSettingsLazy /></Suspense>} />
                          <Route path="treasury" element={<Suspense fallback={<PageLoading />}><TreasuryLazy /></Suspense>} />
                          <Route path="treasury-overview" element={<Suspense fallback={<PageLoading />}><DaoTreasuryOverviewLazy /></Suspense>} />
                          <Route path="contributors" element={<Suspense fallback={<PageLoading />}><ContributorListLazy /></Suspense>} />
                          <Route path="analytics" element={<Suspense fallback={<PageLoading />}><CommunityVaultAnalyticsLazy /></Suspense>} />
                          <Route path="disbursements" element={<Suspense fallback={<PageLoading />}><DisbursementsLazy /></Suspense>} />
                          {/* Per-DAO pages. daos.tsx navigates to /dao/:id; every page below reads useParams().id */}
                          <Route path=":id">
                            <Route index element={<Suspense fallback={<PageLoading />}><DaoOverviewLazy /></Suspense>} />
                            <Route path="overview" element={<Navigate to=".." relative="path" replace />} />
                            <Route path="treasury" element={<Suspense fallback={<PageLoading />}><DaoIdTreasuryLazy /></Suspense>} />
                            <Route path="contributions" element={<Suspense fallback={<PageLoading />}><DaoContributionsLazy /></Suspense>} />
                            <Route path="my-contributions" element={<Suspense fallback={<PageLoading />}><DaoContributionsLazy /></Suspense>} />
                            <Route path="governance" element={<Suspense fallback={<PageLoading />}><DaoGovernanceLazy /></Suspense>} />
                            <Route path="settings" element={<Suspense fallback={<PageLoading />}><DaoIdSettingsLazy /></Suspense>} />
                            <Route path="chat" element={<Suspense fallback={<PageLoading />}><DaoChatLazy /></Suspense>} />
                            <Route path="checkout" element={<Suspense fallback={<PageLoading />}><DaoCheckoutLazy /></Suspense>} />
                            <Route path="subscription" element={<Suspense fallback={<PageLoading />}><DaoSubscriptionLazy /></Suspense>} />
                            <Route path="members" element={<Suspense fallback={<PageLoading />}><DaoMembersLazy /></Suspense>} />
                            <Route path="rules" element={<Suspense fallback={<PageLoading />}><DaoRulesLazy /></Suspense>} />
                          </Route>
                        </Route>
                        {/* Nested Wallet routes */}
                        <Route path="/wallet" element={<ProtectedRoute><WalletLayout /></ProtectedRoute>}>
                          <Route index element={<Suspense fallback={<PageLoading />}><WalletLazy /></Suspense>} />
                          <Route path="dashboard" element={<Suspense fallback={<PageLoading />}><WalletDashboardLazy /></Suspense>} />
                          <Route path="batch-transfer" element={<Suspense fallback={<PageLoading />}><BatchTransferLazy /></Suspense>} />
                          <Route path="multisig" element={<Suspense fallback={<PageLoading />}><MultisigLazy /></Suspense>} />
                          <Route path="dao-treasury" element={<Suspense fallback={<PageLoading />}><DaoTreasuryLazy /></Suspense>} />
                          <Route path="bill-split" element={<Suspense fallback={<PageLoading />}><BillSplitPageLazy /></Suspense>} />
                          <Route path="recurring-payments" element={<Suspense fallback={<PageLoading />}><RecurringPaymentsPageLazy /></Suspense>} />
                        </Route>
                        {/* Admin routes - New Week 2 Dashboard */}
                        <Route path="/admin" element={<AdminRoute><Suspense fallback={<PageLoading />}><AdminLayoutLazy /></Suspense></AdminRoute>}>
                          <Route index element={<Navigate to="/admin/analytics" replace />} />
                          <Route path="analytics" element={<Suspense fallback={<PageLoading />}><AdminAnalyticsLazy /></Suspense>} />
                          <Route path="settings" element={<Suspense fallback={<PageLoading />}><AdminSettingsLazy /></Suspense>} />
                          <Route path="users" element={<Suspense fallback={<PageLoading />}><AdminUsersLazy /></Suspense>} />
                          <Route path="beta-access" element={<Suspense fallback={<PageLoading />}><AdminBetaAccessLazy /></Suspense>} />
                          <Route path="daos" element={<Suspense fallback={<PageLoading />}><AdminDAOsLazy /></Suspense>} />
                          <Route path="health" element={<Suspense fallback={<PageLoading />}><AdminHealthLazy /></Suspense>} />
                          <Route path="ai-monitoring" element={<Suspense fallback={<PageLoading />}><AILayerMonitoringLazy /></Suspense>} />
                          {/* Admin Monitoring Hub */}
                          <Route path="monitoring" element={<Suspense fallback={<PageLoading />}><AdminMonitoringHubLazy /></Suspense>} />
                          {/* Admin Monitoring Pages */}
                          <Route path="dashboard-overview" element={<Suspense fallback={<PageLoading />}><AdminDashboardOverviewLazy /></Suspense>} />
                          <Route path="defi-monitoring" element={<Suspense fallback={<PageLoading />}><AdminDeFiMonitoringLazy /></Suspense>} />
                          <Route path="cefi-monitoring" element={<Suspense fallback={<PageLoading />}><AdminCeFiMonitoringLazy /></Suspense>} />
                          <Route path="health-monitoring" element={<Suspense fallback={<PageLoading />}><AdminHealthMonitoringLazy /></Suspense>} />
                          <Route path="liquidity-monitoring" element={<Suspense fallback={<PageLoading />}><AdminLiquidityMonitoringLazy /></Suspense>} />
                          <Route path="revenue-tracking" element={<Suspense fallback={<PageLoading />}><AdminRevenueTrackingLazy /></Suspense>} />
                          <Route path="payment-providers" element={<Suspense fallback={<PageLoading />}><AdminPaymentProvidersLazy /></Suspense>} />
                          <Route path="agent-monitoring" element={<Suspense fallback={<PageLoading />}><AdminAgentMonitoringLazy /></Suspense>} />
                          {/* Admin Additional Monitoring Pages */}
                          <Route path="growth" element={<Suspense fallback={<PageLoading />}><AdminPlatformGrowthLazy /></Suspense>} />
                          <Route path="api-usage" element={<Suspense fallback={<PageLoading />}><AdminAPIUsageLazy /></Suspense>} />
                          <Route path="tokenomics" element={<Suspense fallback={<PageLoading />}><AdminTokenomicsLazy /></Suspense>} />
                          <Route path="support-tickets" element={<Suspense fallback={<PageLoading />}><AdminSupportTicketsLazy /></Suspense>} />
                          {/* Admin Community & Engagement Pages */}
                          <Route path="referrals" element={<Suspense fallback={<PageLoading />}><AdminReferralsLazy /></Suspense>} />
                          <Route path="leaderboard" element={<Suspense fallback={<PageLoading />}><AdminLeaderboardLazy /></Suspense>} />
                          <Route path="rewards" element={<Suspense fallback={<PageLoading />}><AdminRewardsLazy /></Suspense>} />
                          <Route path="achievements" element={<Suspense fallback={<PageLoading />}><AdminAchievementsLazy /></Suspense>} />
                          <Route path="announcements" element={<Suspense fallback={<PageLoading />}><AdminAnnouncementsLazy /></Suspense>} />
                          <Route path="dao-analytics" element={<Suspense fallback={<PageLoading />}><AdminDAOAnalyticsLazy /></Suspense>} />
                          <Route path="billing" element={<Suspense fallback={<PageLoading />}><AdminBillingDashboardLazy /></Suspense>} />
                          <Route path="payments" element={<Suspense fallback={<PageLoading />}><PaymentReconciliationLazy /></Suspense>} />
                          <Route path="valuation-assets" element={<Suspense fallback={<PageLoading />}><AdminValuationAssetsLazy /></Suspense>} />
                        </Route>
                        {/* Legacy Admin routes */}
                        <Route path="/superuser" element={<SuperuserRoute><Suspense fallback={<PageLoading />}><SuperUserDashboardLazy /></Suspense></SuperuserRoute>} />
                        <Route path="/admin-old/users" element={<AdminRoute><Suspense fallback={<PageLoading />}><UserManagementLazy /></Suspense></AdminRoute>} />
                        <Route path="/admin-old/daos" element={<AdminRoute><Suspense fallback={<PageLoading />}><DaoModerationLazy /></Suspense></AdminRoute>} />
                        <Route path="/admin-old/settings" element={<AdminRoute><Suspense fallback={<PageLoading />}><SystemSettingsLazy /></Suspense></AdminRoute>} />
                        <Route path="/admin-old/security" element={<AdminRoute><Suspense fallback={<PageLoading />}><SecurityAuditLazy /></Suspense></AdminRoute>} />
                        <Route path="/admin-old/announcements" element={<AdminRoute><Suspense fallback={<PageLoading />}><AnnouncementsManagementLazy /></Suspense></AdminRoute>} />
                        <Route path="/admin-old/pools" element={<AdminRoute><Suspense fallback={<PageLoading />}><PoolManagementLazy /></Suspense></AdminRoute>} />
                        {/* Moved admin billing/payments under /admin layout so they render with admin sidebar */}
                        {/* Protected special routes */}
                        <Route path="/architect-setup" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><ArchitectSetupPageLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/wallet-setup" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><WalletSetupPageLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/subprofile-selection" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><SubprofileSelectionPageLazy /></Suspense></ProtectedRoute>} />
                        {/* Unified Trading Hub - Scalable to 100+ exchanges */}
                        <Route path="/trading" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><TradingPageLazy /></Suspense></ProtectedRoute>} />
                        {/* Visual Strategy Builder (code-split) */}
                        <Route path="/builder" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><VisualStrategyBuilderLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/builder/:id" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><VisualStrategyBuilderLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/yuki-dashboard" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><YukiDashboardPageLazy /></Suspense></ProtectedRoute>} />
                        {/* Legacy Exchange Markets - Phase 1 & 2 CCXT Integration */}
                        <Route path="/exchange-markets" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><ExchangeMarketsLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/defi-dex" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><DeFiDEXAnalyticsLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/leaderboard" element={<Suspense fallback={<PageLoading />}><ReputationLeaderboardLazy /></Suspense>} />
                        <Route path="/reputation-dashboard" element={<Suspense fallback={<PageLoading />}><ReputationDashboardLazy /></Suspense>} />
                        <Route path="/minipay" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><MiniPayDemoLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/checkout" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><CheckoutLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/subscribe" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><SubscribeLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/achievements" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><AchievementSystemPageLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/analyzer" element={<AdminRoute><Suspense fallback={<PageLoading />}><AnalyzerDashboardLazy /></Suspense></AdminRoute>} />
                        <Route path="/defender" element={<AdminRoute><Suspense fallback={<PageLoading />}><DefenderMonitorLazy /></Suspense></AdminRoute>} />
                        <Route path="/elders" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><EldersPageLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/events" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><EventsPageLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/escrow-analytics" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><EscrowAnalyticsLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/escrow/:id" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><EscrowDetailLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/synchronizer" element={<AdminRoute><Suspense fallback={<PageLoading />}><SynchronizerMonitorLazy /></Suspense></AdminRoute>} />
                        <Route path="/treasury-intelligence" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><TreasuryIntelligenceLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/unified-dashboard" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><UnifiedDashboardLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/revenue-dashboard" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><RevenueDashboardLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/maonovault-dashboard" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><MaonoVaultDashboardLazy /></Suspense></ProtectedRoute>} />
                        {/* Vault & Staking Routes (NEW - Session Complete) */}
                        <Route path="/vaults" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><VaultListPageLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/vaults/:vaultId" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><VaultDetailRoute /></Suspense></ProtectedRoute>} />
                        <Route path="/my-vaults" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><MyVaultsPageLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/staking" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><StakingComponentLazy /></Suspense></ProtectedRoute>} />
                        {/* Cross-chain bridge route */}
                        <Route path="/cross-chain" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><CrossChainHubLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/cross-chain/bridge" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><CrossChainBridgePageLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/cross-chain/swap" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><CrossChainSwapPageLazy /></Suspense></ProtectedRoute>} />
                        {/* Additional discovered pages (previously unreferenced) */}
                        <Route path="/activity" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><ActivityLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/analytics-dashboard" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><AnalyticsDashboardLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/morio-hub" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><MorioHubLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/payment-requests" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><PaymentRequestsLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/protocol" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><ProtocolLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/vault-success" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><VaultSuccessLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/admin/audit-viewer" element={<AdminRoute><Suspense fallback={<PageLoading />}><AuditViewerLazy /></Suspense></AdminRoute>} />
                        <Route path="/admin/recovery" element={<AdminRoute><Suspense fallback={<PageLoading />}><RecoveryDashboardLazy /></Suspense></AdminRoute>} />
                        <Route path="/admin/security-settings" element={<AdminRoute><Suspense fallback={<PageLoading />}><SecuritySettingsLazy /></Suspense></AdminRoute>} />
                        <Route path="/analytics/vaults" element={<ProtectedRoute><Suspense fallback={<PageLoading />}><VaultAnalyticsDashboardLazy /></Suspense></ProtectedRoute>} />
                        <Route path="/invite/:token" element={<Suspense fallback={<PageLoading />}><InviteTokenLazy /></Suspense>} />
                        {/* Catch-all 404 */}
                        <Route path="*" element={<NotFound />} />
                      </Routes>
                    </main>

                    {isAuthenticated && <Suspense fallback={null}><MobileNav /></Suspense>}
                    {isAuthenticated && <MorioFloatingChat />}
                  </div>
                </MorioProvider>
                </DaoProvider>
              </PersonaProvider>
            </TooltipProvider>
          </ThemeProvider>
        </NavigationProvider>
    );
  } catch (error) {
    console.error('App component error:', error);
    return (
      <div className="p-5 text-red-600 bg-black">
        <h1>Error Loading Application</h1>
        <p>{error instanceof Error ? error.message : 'Unknown error'}</p>
      </div>
    );
  }
}

export default App;
