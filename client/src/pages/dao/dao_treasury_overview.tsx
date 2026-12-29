
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useDaoContext } from "@/contexts/dao-context";
import { useAuth } from "@/contexts/auth-context";
import { authClient } from "@/utils/authClient";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { WorkspaceHeader } from "@/components/layouts/WorkspaceHeader";
import { ErrorState, LoadingState, UnauthorizedState } from "@/components/ui/fintech-states";
import { 
  Users, 
  TrendingUp, 
  Vote, 
  Clock, 
  Target, 
  AlertCircle,
  CheckCircle,
  UserPlus,
  Wallet,
  Calendar,
  MessageCircle,
  ChevronRight
} from "lucide-react";
import { apiGet } from "@/lib/api";
import { useToast } from "@/hooks/use-toast";

interface DaoStats {
  totalMembers: number;
  newMembersThisWeek: number;
  activeProposals: number;
  treasuryBalance: string | null;
  treasuryBalanceCurrency: string | null;
  fundingGoal: string;
  fundingGoalCurrency: string;
  fundingProgress: number | null;
  planExpiresAt: string | null;
  daysLeft: number;
  status: 'active' | 'expiring' | 'expired';
}

export default function DaoDashboard() {
  const { daoId: routeDaoId } = useParams();
  const navigate = useNavigate();
  const { identityTransition } = useAuth();
  const { userId, identityGeneration, isTransitionSettled } = identityTransition;
  const effectiveUserId = isTransitionSettled ? userId : null;
  const { daos, selectedDaoId, membershipState, selectionState } = useDaoContext();
  const isRouteDaoAuthorized =
    Boolean(routeDaoId) &&
    membershipState.status === 'ready' &&
    daos.some((dao) => dao.id === routeDaoId);
  const daoId = routeDaoId
    ? isRouteDaoAuthorized
      ? routeDaoId
      : undefined
    : selectionState.status === 'authorized'
      ? selectedDaoId ?? undefined
      : undefined;
  const daosLoading = membershipState.status === 'loading' || selectionState.status === 'loading';
  const { toast } = useToast();
  const [stats, setStats] = useState<DaoStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [retryToken, setRetryToken] = useState(0);

  const latestScopeRef = useRef({
    userId: effectiveUserId,
    identityGeneration,
    isTransitionSettled,
    daoId: daoId ?? null,
  });
  latestScopeRef.current = {
    userId: effectiveUserId,
    identityGeneration,
    isTransitionSettled,
    daoId: daoId ?? null,
  };

  useEffect(() => {
    setStats(null);
    if (!isTransitionSettled || !effectiveUserId) {
      setLoading(!isTransitionSettled);
      return;
    }
    if (daosLoading) {
      setLoading(true);
      return;
    }
    if (!daoId) {
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    const capturedUserId = effectiveUserId;
    const capturedGeneration = identityGeneration;
    const capturedDaoId = daoId;

    const isStillCurrent = () => {
      const latest = latestScopeRef.current;
      return (
        !controller.signal.aborted &&
        latest.isTransitionSettled &&
        latest.userId === capturedUserId &&
        latest.identityGeneration === capturedGeneration &&
        latest.daoId === capturedDaoId
      );
    };

    const fetchDashboardStats = async () => {
      setLoading(true);
      try {
        const data = await authClient.get(`/api/v1/daos/${capturedDaoId}/dashboard-stats`, {
          signal: controller.signal,
        });
        if (!isStillCurrent()) return;
        setStats(data);
      } catch (error) {
        if (
          (error instanceof DOMException && error.name === 'AbortError') ||
          (error instanceof Error && error.name === 'AbortError') ||
          !isStillCurrent()
        ) {
          return;
        }
        toast({
          title: "Error loading dashboard",
          description: "Failed to fetch DAO statistics",
          variant: "destructive"
        });
      } finally {
        if (isStillCurrent()) {
          setLoading(false);
        }
      }
    };

    void fetchDashboardStats();

    return () => {
      controller.abort();
    };
  }, [daoId, daosLoading, effectiveUserId, identityGeneration, isTransitionSettled, retryToken, toast]);

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'active': return 'bg-green-500';
      case 'expiring': return 'bg-yellow-500';
      case 'expired': return 'bg-red-500';
      default: return 'bg-gray-500';
    }
  };

  const getStatusIcon = (status: string) => {
    switch (status) {
      case 'active': return <CheckCircle className="w-5 h-5 text-green-500" />;
      case 'expiring': return <AlertCircle className="w-5 h-5 text-yellow-500" />;
      case 'expired': return <AlertCircle className="w-5 h-5 text-red-500" />;
      default: return null;
    }
  };

  if (loading || (!daoId && daosLoading)) {
    return (
      <div className="mx-auto max-w-7xl p-8 flex justify-center">
        <LoadingState label="Loading community treasury overview..." />
      </div>
    );
  }

  if (routeDaoId && !isRouteDaoAuthorized) {
    return (
      <div className="mx-auto max-w-4xl p-6 space-y-4">
        <UnauthorizedState
          title="Community access unavailable"
          message="You do not have an approved membership for this community."
        />
        <Button variant="outline" onClick={() => navigate('/daos')}>
          Browse communities
        </Button>
      </div>
    );
  }

  if (!daoId) {
    return (
      <div className="mx-auto max-w-4xl p-8 text-center space-y-4">
        <p className="text-muted-foreground">Select a community to view its treasury overview.</p>
        <Link to="/daos"><Button>Browse communities</Button></Link>
      </div>
    );
  }

  if (!stats) {
    return (
      <div className="mx-auto max-w-4xl p-8">
        <ErrorState
          title="Couldn't load community statistics"
          message="Unable to fetch treasury overview metrics right now."
          onRetry={() => setRetryToken((t) => t + 1)}
        />
      </div>
    );
  }

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
      <WorkspaceHeader
        environment="okedi"
        title="Treasury & Community Overview"
        description="Track membership, funding progress, active decisions and plan status."
        actions={
          <Badge className={`${getStatusColor(stats.status)} text-white`}>
            {stats.status.toUpperCase()}
          </Badge>
        }
      />

      {/* Key Metrics Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
        {/* Member Stats */}
        <Card className="hover:shadow-lg transition-shadow">
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium text-gray-600">Total Members</CardTitle>
            <Users className="w-5 h-5 text-blue-500" />
          </CardHeader>
          <CardContent>
            <div className="text-3xl font-bold">{stats.totalMembers}</div>
            <div className="flex items-center mt-2 text-sm">
              <UserPlus className="w-4 h-4 text-green-500 mr-1" />
              <span className="text-green-500 font-medium">+{stats.newMembersThisWeek}</span>
              <span className="text-gray-500 ml-1">this week</span>
            </div>
          </CardContent>
        </Card>

        {/* Funding Progress */}
        <Card className="hover:shadow-lg transition-shadow">
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium text-gray-600">Funding Progress</CardTitle>
            <Target className="w-5 h-5 text-purple-500" />
          </CardHeader>
          <CardContent>
            <div className="text-3xl font-bold">
              {stats.treasuryBalance === null ? 'Valuation unavailable' : `$${stats.treasuryBalance} USD`}
            </div>
            <div className="mt-2 space-y-2">
              <div className="flex justify-between text-sm">
                <span className="text-gray-500">Goal: ${stats.fundingGoal} {stats.fundingGoalCurrency}</span>
                <span className="font-medium">{stats.fundingProgress == null ? '—' : `${stats.fundingProgress}%`}</span>
              </div>
              {stats.fundingProgress == null
                ? <p className="text-xs text-gray-500">Progress unavailable until treasury valuation is complete.</p>
                : <Progress value={stats.fundingProgress} className="h-2" />}
            </div>
          </CardContent>
        </Card>

        {/* Voting Activity */}
        <Card className="hover:shadow-lg transition-shadow">
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium text-gray-600">Voting Activity</CardTitle>
            <Vote className="w-5 h-5 text-orange-500" />
          </CardHeader>
          <CardContent>
            <div className="text-3xl font-bold">{stats.activeProposals}</div>
            <p className="text-sm text-muted-foreground mt-2">active proposals</p>
            <Button
              variant="link"
              className="p-0 mt-2 text-primary"
              onClick={() => navigate(`/dao/${daoId}/governance`)}
            >
              View all <ChevronRight className="w-4 h-4 ml-1" aria-hidden="true" />
            </Button>
          </CardContent>
        </Card>

        {/* Expiry Countdown */}
        <Card className={`hover:shadow-lg transition-shadow border-l-4 ${
          stats.status === 'active' ? 'border-green-500' :
          stats.status === 'expiring' ? 'border-yellow-500' : 'border-red-500'
        }`}>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Plan Status</CardTitle>
            {getStatusIcon(stats.status)}
          </CardHeader>
          <CardContent>
            <div className="text-3xl font-bold">{stats.daysLeft} days</div>
            <p className="text-sm text-muted-foreground mt-2">
              {stats.status === 'expiring' ? 'Expiring soon — extend now' : 
               stats.status === 'expired' ? 'Plan expired — renew now' : 'remaining'}
            </p>
            {stats.status !== 'active' && (
              <Button
                className="w-full mt-3"
                onClick={() => navigate(`/dao/${daoId}/subscription`)}
              >
                Extend Plan
              </Button>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Quick Actions */}
      <Card>
        <CardHeader>
          <CardTitle>Quick Actions</CardTitle>
        </CardHeader>
        <CardContent className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <Button
            variant="outline"
            className="flex items-center gap-2 min-h-11"
            onClick={() => navigate(`/dao/${daoId}/contributions`)}
          >
            <Wallet className="w-4 h-4" aria-hidden="true" />
            Add Funds
          </Button>
          <Button
            variant="outline"
            className="flex items-center gap-2 min-h-11"
            onClick={() => navigate(`/dao/${daoId}/governance`)}
          >
            <Vote className="w-4 h-4" aria-hidden="true" />
            Create Proposal
          </Button>
          <Button
            variant="outline"
            className="flex items-center gap-2 min-h-11"
            onClick={() => navigate('/events')}
          >
            <Calendar className="w-4 h-4" aria-hidden="true" />
            Community Events
          </Button>
          <Button
            variant="outline"
            className="flex items-center gap-2 min-h-11"
            onClick={() => navigate(`/dao/${daoId}/chat`)}
          >
            <MessageCircle className="w-4 h-4" aria-hidden="true" />
            Open Chat
          </Button>
        </CardContent>
      </Card>

      {/* Treasury & Contributions Navigation */}
      <Card>
        <CardHeader>
          <CardTitle>Financial Records &amp; Governance</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-3">
          <Button variant="outline" onClick={() => navigate(`/dao/${daoId}/treasury`)}>
            Open Treasury &amp; Settlements
          </Button>
          <Button variant="outline" onClick={() => navigate(`/dao/${daoId}/contributions`)}>
            View Contribution Ledger
          </Button>
          <Button variant="outline" onClick={() => navigate(`/dao/${daoId}/members`)}>
            Manage Members
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
