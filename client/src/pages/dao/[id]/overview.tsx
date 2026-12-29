import React, { useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Users, DollarSign, TrendingUp, Settings } from 'lucide-react';
import { authClient } from '@/utils/authClient';
import { useAuth } from '@/contexts/auth-context';
import { useDaoContext } from '@/contexts/dao-context';
import { WorkspaceHeader } from '@/components/layouts/WorkspaceHeader';
import { ErrorState, LoadingState, UnauthorizedState } from '@/components/ui/fintech-states';
import { Money } from '@/components/ui/money';

export default function DaoOverviewPage() {
  const { id: daoId } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState('overview');
  const { identityTransition: { userId, isTransitionSettled } } = useAuth();
  const { daos, membershipState } = useDaoContext();
  const isAuthorizedDao =
    Boolean(daoId) &&
    membershipState.status === 'ready' &&
    daos.some((d) => d.id === daoId);

  const { data: dao, isLoading, error, refetch } = useQuery({
    queryKey: ['identity', userId, 'dao', daoId, 'overview'],
    queryFn: ({ signal }) => authClient.get<any>(`/api/v1/daos/${encodeURIComponent(String(daoId))}`, { signal }),
    enabled: Boolean(daoId) && isTransitionSettled && Boolean(userId) && isAuthorizedDao,
  });

  const { data: stats } = useQuery({
    queryKey: ['identity', userId, 'dao', daoId, 'dashboard-stats'],
    queryFn: ({ signal }) =>
      authClient.get<any>(`/api/v1/daos/${encodeURIComponent(String(daoId))}/dashboard-stats`, { signal }),
    enabled: Boolean(daoId) && isTransitionSettled && Boolean(userId) && isAuthorizedDao,
  });

  if (!daoId) {
    return (
      <div className="mx-auto max-w-4xl p-6">
        <ErrorState title="Invalid community" message="No community ID was provided." />
      </div>
    );
  }

  if (!isTransitionSettled || membershipState.status === 'loading') {
    return (
      <div className="mx-auto max-w-4xl p-6">
        <LoadingState label="Loading community..." />
      </div>
    );
  }

  if (membershipState.status === 'error') {
    return (
      <div className="mx-auto max-w-4xl p-6">
        <ErrorState title="Unable to load community access" message={membershipState.error} />
      </div>
    );
  }

  if (!isAuthorizedDao) {
    return (
      <div className="mx-auto max-w-4xl p-6 space-y-4">
        <UnauthorizedState
          title="Community access unavailable"
          message="You do not have an approved membership for this DAO, or the DAO is unavailable."
        />
        <Button variant="outline" onClick={() => navigate('/daos')}>
          Browse communities
        </Button>
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="mx-auto max-w-4xl p-6">
        <LoadingState label="Loading community overview..." />
      </div>
    );
  }
  if (error || !dao) {
    return (
      <div className="mx-auto max-w-4xl p-6">
        <ErrorState
          title="Error loading community"
          message={error instanceof Error ? error.message : 'Unable to load community details.'}
          onRetry={() => void refetch()}
        />
      </div>
    );
  }

  const handleTabChange = (value: string) => {
    setActiveTab(value);
    // Navigate when tab is clicked
    if (value !== 'overview') {
      navigate(`/dao/${daoId}/${value}`);
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-6 px-4 py-6 sm:px-6">
      {/* Header */}
      <WorkspaceHeader
        environment="okedi"
        title={dao.name || 'Community'}
        description={dao.description || 'Community overview, members and shared financial activity.'}
        actions={
          <Button onClick={() => navigate(`/dao/${daoId}/settings`)} className="gap-2">
            <Settings className="w-4 h-4" />
            Community settings
          </Button>
        }
      />

      {/* Navigation Tabs */}
      <Tabs value={activeTab} onValueChange={handleTabChange} className="w-full">
        <div className="overflow-x-auto pb-2">
          <TabsList className="flex w-max min-w-full justify-start bg-muted p-1">
          <TabsTrigger value="overview" className="shrink-0 text-xs sm:text-sm">Overview</TabsTrigger>
          <TabsTrigger value="chat" className="shrink-0 text-xs sm:text-sm gap-1">
            💬
            <span className="hidden sm:inline">Chat</span>
          </TabsTrigger>
          <TabsTrigger value="members" className="shrink-0 text-xs sm:text-sm gap-1">
            <Users className="w-3 h-3" />
            <span className="hidden sm:inline">Members</span>
          </TabsTrigger>
          <TabsTrigger value="governance" className="shrink-0 text-xs sm:text-sm">Decisions</TabsTrigger>
          <TabsTrigger value="treasury" className="shrink-0 text-xs sm:text-sm gap-1">
            <DollarSign className="w-3 h-3" />
            <span className="hidden sm:inline">Treasury</span>
          </TabsTrigger>
          <TabsTrigger value="subscription" className="shrink-0 text-xs sm:text-sm">Billing</TabsTrigger>
          <TabsTrigger value="settings" className="shrink-0 text-xs sm:text-sm gap-1">
            <Settings className="w-3 h-3" />
            <span className="hidden sm:inline">Settings</span>
          </TabsTrigger>
          </TabsList>
        </div>

        {/* Overview Tab Content */}
        <TabsContent value="overview" className="space-y-6 mt-6">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-medium flex items-center gap-2">
                  <Users className="w-5 h-5 text-blue-500" />
                  Members
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="text-3xl font-bold text-foreground">{dao.memberCount ?? 0}</div>
                <p className="text-xs text-muted-foreground mt-1">Active members</p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-medium flex items-center gap-2">
                  <DollarSign className="w-5 h-5 text-emerald-500" aria-hidden="true" />
                  Treasury
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="text-3xl font-bold text-foreground">
                  <Money
                    amount={dao.treasuryBalance}
                    currency="USD"
                    size="xl"
                    unavailableLabel="Valuation unavailable"
                  />
                </div>
                <p className="text-xs text-muted-foreground mt-1">Indexed position valuation</p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-medium flex items-center gap-2">
                  <TrendingUp className="w-5 h-5 text-purple-500" aria-hidden="true" />
                  Status
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="text-3xl font-bold text-foreground capitalize">{dao.status || 'Active'}</div>
                <p className="text-xs text-muted-foreground mt-1">Community status</p>
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader>
              <CardTitle>About This Community</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div>
                <h3 className="font-semibold text-sm mb-2 text-foreground">Description</h3>
                <p className="text-muted-foreground">{dao.description || 'No description provided'}</p>
              </div>
              {dao.recentActivity && (
                <div>
                  <h3 className="font-semibold text-sm mb-2 text-foreground">Recent Activity</h3>
                  <p className="text-muted-foreground">{dao.recentActivity}</p>
                </div>
              )}
              <div className="pt-4 border-t border-border">
                <h3 className="font-semibold text-sm mb-3 text-foreground">Community Workspaces</h3>
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
                  <Button variant="outline" size="sm" onClick={() => navigate(`/dao/${daoId}/contributions`)}>
                    Contributions
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => navigate(`/dao/${daoId}/my-contributions`)}>
                    My Contributions
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => navigate(`/dao/${daoId}/treasury`)}>
                    Treasury &amp; Payouts
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => navigate(`/dao/${daoId}/governance`)}>
                    Community Decisions
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => navigate(`/dao/${daoId}/members`)}>
                    Members &amp; Invites
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => navigate(`/dao/${daoId}/rules`)}>
                    Community Rules
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => navigate(`/dao/${daoId}/chat`)}>
                    Community Chat
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => navigate('/elders')}>
                    Elders &amp; Agents
                  </Button>
                </div>
              </div>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
