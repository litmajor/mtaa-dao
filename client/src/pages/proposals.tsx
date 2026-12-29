// pages/proposals/index.tsx – Proposals Page

import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "../components/ui/button";
import { Badge } from "../components/ui/badge";
import { Plus, Filter, MessageSquare, Users } from "lucide-react";
import ProposalCard from "../components/proposal-card";
import PollProposalCard from "../components/poll-proposal-card";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import VotingModal from "../components/voting-modal";
import { ProposalLeaderboard } from "../components/proposal_leaderboard";
import DaoChat from "../components/dao-chat";
import { authFetchWrapper } from "@/utils/authClient";
import { t } from '@/lib/uiLabels';
import { useAuth } from '@/contexts/auth-context';
import { useDaoContext } from '@/contexts/dao-context';
import { WorkspaceHeader } from '@/components/layouts/WorkspaceHeader';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/fintech-states';

export default function Proposals() {
  const [selectedProposal, setSelectedProposal] = useState<any>(null);
  const [showVotingModal, setShowVotingModal] = useState(false);
  const [filter, setFilter] = useState("all");
  const [showChat, setShowChat] = useState(false);
  const navigate = useNavigate();
  const { user } = useAuth();
  const { selectedDao, selectedDaoId } = useDaoContext();

  // Fetch proposals (live data)
  // There is no global /api/proposals route; /api/dashboard/proposals returns active
  // proposals across the user's DAOs as a bare array.
  const { data: proposals, isLoading: proposalsLoading, error: proposalsError, refetch: refetchProposals } = useQuery({
    queryKey: ["/api/dashboard/proposals"],
    queryFn: async () => {
      const res = await authFetchWrapper("/api/dashboard/proposals");
      if (!res.ok) throw new Error(`Request failed (${res.status})`);
      const payload = await res.json();
      const list = Array.isArray(payload) ? payload : payload?.data;
      return Array.isArray(list) ? list : [];
    },
  });

  const filteredProposals = proposals?.filter((proposal: any) => {
    if (filter === "all") return true;
    if (filter === "active") return proposal.status === "active";
    if (filter === "ended") return proposal.status === "resolved" || proposal.status === "expired";
    return true;
  });

  // --- Governance Intelligence Helpers ---------------------------------
  const timeRemainingHours = (endsAt?: string | number) => {
    if (!endsAt) return Infinity;
    const t = typeof endsAt === 'string' ? Date.parse(endsAt) : endsAt;
    return Math.max(0, Math.floor((t - Date.now()) / 1000 / 3600));
  };

  const classifyImpact = (p: any) => {
    const impact = p?.treasuryImpact || 0;
    if (impact >= 50000) return 'treasury';
    if (impact >= 10000) return 'high';
    return 'normal';
  };

  const computeSentiment = (p: any) => {
    const yes = p?.votes?.yes || p?.yes || 0;
    const no = p?.votes?.no || p?.no || 0;
    const abstain = p?.votes?.abstain || p?.abstain || 0;
    const total = Math.max(yes + no + abstain, 1);
    return {
      yesPct: Math.round((yes / total) * 100),
      noPct: Math.round((no / total) * 100),
      abstainPct: Math.round((abstain / total) * 100),
      totalVotes: total,
    };
  };

  // --- Summary and Featured logic -------------------------------------
  const activeProposals = (proposals || []).filter((p: any) => p?.status === 'active');
  const activeCount = activeProposals.length;
  const participationApprox = Math.round((activeProposals.reduce((s: number, p: any) => s + (p?.participation || p?.turnout || 0), 0) / Math.max(activeProposals.length, 1)) || 0);
  const endingSoon = activeProposals.filter((p: any) => timeRemainingHours(p?.endsAt) <= 48);
  const criticalVotes = activeProposals.filter((p: any) => (p?.critical) || (p?.treasuryImpact && p?.treasuryImpact > 20000)).length;
  const treasuryImpactTotal = activeProposals.reduce((s: number, p: any) => s + (p?.treasuryImpact || 0), 0);

  // Choose featured proposals: ending soon, high impact, controversial, high engagement
  const highImpact = activeProposals.filter((p:any) => (p?.treasuryImpact || 0) >= 10000);
  const controversial = activeProposals.filter((p:any)=>{
    const s = computeSentiment(p);
    return s.yesPct >= 30 && s.yesPct <= 70 && s.totalVotes > 10;
  });
  const highEngagement = [...activeProposals].sort((a:any,b:any)=> (b?.votes?.total || b?.votesTotal || 0) - (a?.votes?.total || a?.votesTotal || 0)).slice(0,5);

  const featuredCandidates = [...endingSoon, ...highImpact, ...controversial, ...highEngagement];
  const featuredSet = Array.from(new Map(featuredCandidates.map((p:any)=>[p?.id, p])).values()).slice(0,3);
  const featuredIds = new Set(featuredSet.map((p:any)=>p?.id));
  const feedProposals = (filteredProposals || []).filter((p:any)=>!featuredIds.has(p?.id));

  // Compact proposal row for scanning
  const CompactProposalRow = ({ proposal }: { proposal: any }) => {
    const s = computeSentiment(proposal);
    const hrs = timeRemainingHours(proposal?.endsAt);
    const statusColor = proposal?.status === 'active' ? 'bg-blue-500' : proposal?.status === 'resolved' ? 'bg-green-500' : 'bg-slate-500';
    return (
      <div className="w-full flex flex-col sm:flex-row sm:items-center justify-between gap-4 py-3 px-4 rounded-lg bg-card border border-border">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className={`inline-block px-2 py-0.5 text-xs rounded ${statusColor} text-white shrink-0`}>{proposal?.status || 'unknown'}</span>
            <button
              type="button"
              className="text-sm font-semibold text-foreground truncate text-left hover:underline"
              onClick={() => handleProposalClick(proposal)}
            >
              {proposal?.title}
            </button>
          </div>
          <div className="text-xs text-muted-foreground mt-1 truncate">{proposal?.proposer || proposal?.author || 'Unknown'} • {proposal?.daoName || 'Community'}</div>

          <div className="mt-2">
            <div className="w-full bg-muted rounded-full h-2 overflow-hidden">
              <div className="bg-emerald-500 h-2" style={{ width: `${s.yesPct}%` }} />
            </div>
            <div className="flex items-center gap-3 text-xs text-muted-foreground mt-1">
              <div>{s.yesPct}% / {s.noPct}%</div>
              <div>{s.totalVotes} votes</div>
              <div>{hrs === Infinity ? 'No deadline' : `${hrs}h left`}</div>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <Button size="sm" variant="default" className="min-h-10" onClick={() => { setSelectedProposal(proposal); setShowVotingModal(true); }}>Vote</Button>
          <Button size="sm" variant="outline" className="min-h-10" onClick={() => handleProposalClick(proposal)}>View</Button>
        </div>
      </div>
    );
  };

  const handleVoteClick = (proposal: any) => {
    setSelectedProposal(proposal);
    setShowVotingModal(true);
  };

  const handleProposalClick = (proposal: any) => {
    navigate(`/proposals/${proposal.id}`);
  };


  if (proposalsLoading) {
    return (
      <div className="max-w-7xl mx-auto p-8 flex justify-center">
        <LoadingState label={`Loading ${t('proposals').toLowerCase()}...`} />
      </div>
    );
  }
  if (proposalsError) {
    return (
      <div className="max-w-4xl mx-auto p-8">
        <ErrorState
          title={`Failed to load ${t('proposals').toLowerCase()}`}
          message={proposalsError.message}
          onRetry={() => void refetchProposals()}
        />
      </div>
    );
  }
  if (!proposals || proposals.length === 0) {
    return (
      <div className="max-w-2xl mx-auto py-10 px-4">
        <EmptyState
          title={`No ${t('proposals').toLowerCase()} yet`}
          description="Be the first to suggest what your community should do. Pick a community to create a proposal."
          actionLabel="Choose a community"
          onAction={() => navigate('/daos')}
        />
      </div>
    );
  }

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-8">
      {/* Header */}
      <WorkspaceHeader
        environment="okedi"
        title="Community decisions"
        description="Review active proposals, vote on community decisions and track quorum."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant={showChat ? "default" : "outline"}
              onClick={() => setShowChat(!showChat)}
            >
              <MessageSquare className="mr-2 h-4 w-4" aria-hidden="true" />
              {showChat ? "Hide Chat" : "Group Chat"}
            </Button>
            <Button
              onClick={() => navigate(selectedDaoId ? `/dao/${selectedDaoId}/governance` : '/daos')}
            >
              <Plus className="mr-2 h-4 w-4" aria-hidden="true" />
              Suggest an Idea
            </Button>
          </div>
        }
      />

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant={filter === "all" ? "primary" : "outline"}
          aria-pressed={filter === "all"}
          onClick={() => setFilter("all")}
        >
          All
        </Button>
        <Button
          variant={filter === "active" ? "primary" : "outline"}
          aria-pressed={filter === "active"}
          onClick={() => setFilter("active")}
        >
          Active
        </Button>
        <Button
          variant={filter === "ended" ? "primary" : "outline"}
          aria-pressed={filter === "ended"}
          onClick={() => setFilter("ended")}
        >
          Ended
        </Button>
      </div>

      {/* Main Content Layout */}
      <div className="grid gap-8 grid-cols-1 lg:grid-cols-3">
        {/* Proposals Section (primary) */}
        <div className="space-y-6 lg:col-span-2">
          {filteredProposals?.length === 0 ? (
            <EmptyState
              title="No proposals match this filter"
              description="Try switching filters or create a proposal inside one of your communities."
              actionLabel={filter !== 'all' ? 'Show all proposals' : 'Choose a community'}
              onAction={() => {
                if (filter !== 'all') {
                  setFilter('all');
                } else {
                  navigate('/daos');
                }
              }}
            />
          ) : (
            <div>
              {/* Governance Summary Layer */}
              <div className="flex flex-wrap items-center gap-2 mb-4">
                <div className="px-3 py-1.5 rounded-md bg-card border border-border text-foreground text-sm font-medium">{activeCount} Active Proposals</div>
                <div className="px-3 py-1.5 rounded-md bg-card border border-border text-muted-foreground text-sm">{participationApprox}% Participation</div>
                <div className="px-3 py-1.5 rounded-md bg-warning/10 border border-warning/30 text-warning text-sm">{criticalVotes} Critical</div>
                <div className="px-3 py-1.5 rounded-md bg-primary/10 border border-primary/30 text-primary text-sm">{endingSoon.length} Ending Soon</div>
                <div className="px-3 py-1.5 rounded-md bg-card border border-border text-muted-foreground text-sm">Treasury Impact: ${treasuryImpactTotal.toLocaleString()}</div>
              </div>

              {/* Active Decision Layer (featured) */}
              {featuredSet.length > 0 && (
                <div className="grid gap-4 mb-6 lg:grid-cols-2">
                  {featuredSet.map((p:any) => (
                    <div key={p.id} className="p-4 bg-card border border-border rounded-xl">
                      {p.proposalType === 'poll' ? (
                        <PollProposalCard proposal={p} />
                      ) : (
                        <div onClick={() => handleProposalClick(p)} className="cursor-pointer">
                          <ProposalCard proposal={p} onVote={() => handleVoteClick(p)} showFullDescription={false} />
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {/* Proposal Feed (compressed) */}
              <div className="space-y-3">
                {feedProposals.map((p:any) => (
                  <CompactProposalRow key={p.id} proposal={p} />
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Sidebar (lower visual weight) */}
        <div className="space-y-6 lg:col-span-1">
          <ProposalLeaderboard />
        </div>

        {/* Chat Panel (collapsible slide-in) */}
        {showChat && (
          <div
            role="dialog"
            aria-label="Community discussion"
            className="fixed right-4 top-20 w-96 max-w-[calc(100vw-2rem)] h-[75vh] bg-card text-card-foreground border border-border rounded-xl shadow-xl z-50 overflow-hidden flex flex-col"
          >
            <div className="flex items-center justify-between p-3 border-b border-border">
              <div className="text-sm font-semibold text-foreground">
                {selectedDao ? `${selectedDao.name} Discussion` : 'Community Discussion'}
              </div>
              <Button size="sm" variant="ghost" onClick={() => setShowChat(false)}>Close</Button>
            </div>
            <div className="p-3 flex-1 overflow-auto">
              {selectedDaoId && user?.id ? (
                <DaoChat
                  daoId={selectedDaoId}
                  daoName={selectedDao?.name || 'Community'}
                  currentUserId={user.id}
                />
              ) : (
                <EmptyState
                  title="Select a community"
                  description="Choose a community from the selector or Communities page to open its discussion."
                  actionLabel="Browse communities"
                  onAction={() => {
                    setShowChat(false);
                    navigate('/daos');
                  }}
                />
              )}
            </div>
          </div>
        )}
      </div>

      {/* Voting Modal */}
      <VotingModal 
        isOpen={showVotingModal} 
        onClose={() => setShowVotingModal(false)}
        proposal={selectedProposal}
      />
    </div>
  );
}
