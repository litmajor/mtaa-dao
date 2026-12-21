import React, { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiGet, apiPost } from '@/lib/api';
import { useNavigate } from "react-router-dom";
import { Plus, Users, DollarSign, TrendingUp, Settings, ArrowUpRight, Sparkles, Crown, Shield, Star, Zap, Globe, Heart, Trophy, Wallet, Eye, ChevronRight, Loader, Loader2 } from 'lucide-react';
import { useToast } from "@/hooks/use-toast";
import ConfirmDialog from '@/components/ConfirmDialog';
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { DaoOnboardingTour } from '@/components/DaoOnboardingTour';
import Shell from '../components/ui/shell';
import { Grid } from '../components/ui/grid';
import { EmptyState, ErrorState } from '@/components/ui/fintech-states';
import type { ClientDAO } from '../../../shared/types/dao';

type DaoRole = "elder" | "proposer" | "member" | null;

// Extends canonical ClientDAO with page-local UI-only fields
interface DAO extends ClientDAO {
  id: any; // API returns number IDs on legacy routes
  isJoined: boolean;
  theme?: string;
  trending?: boolean;
  growthRate?: number;
  recentActivity?: string;
  avatar?: string;
  regionalTags?: string[];
  causeTags?: string[];
  primaryCause?: string;
  featuredMessage?: string;
  enableSocialReactions?: boolean;
  supportCount?: number;
}

export default function EnhancedDAOs() {
  const navigate = useNavigate();
  const tabFromUrl = window.location.hash?.replace('#', '') || 'joined';
  const [activeTab, setActiveTab] = useState(tabFromUrl);
  // Per-DAO mutation state
  const [joiningDaoId, setJoiningDaoId] = useState<number | null>(null);
  const [leavingDaoId, setLeavingDaoId] = useState<number | null>(null);
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const [discoveryFilter, setDiscoveryFilter] = useState<string>('all');

  // Fetch DAOs from API
  const { data: daosData = [], isLoading, error } = useQuery<DAO[]>({
    queryKey: ["/api/v1/daos"],
    queryFn: async () => {
      const data = await apiGet("/api/v1/daos");
      // Add UI properties to each DAO
      return Array.isArray(data) && data.length > 0
        ? data.map((dao: any) => ({
            ...dao,
            gradient: dao.gradient || getGradientForTheme(dao.theme || 'purple'),
            avatar: dao.avatar || getAvatarForCategory(dao.category),
          }))
        : [];
    },
    staleTime: 1 * 60 * 1000, // 1 minute
  });

  // Determine current view based on user's groups
  const joinedDAOs = daosData.filter(dao => dao.isJoined);
  const availableDAOs = daosData.filter(dao => !dao.isJoined);
  const hasNoGroups = joinedDAOs.length === 0;
  const currentView = activeTab || (hasNoGroups ? 'available' : 'joined');

  // Compute displayed list based on currentView + discoveryFilter
  const displayedDaos = React.useMemo(() => {
    let list = currentView === 'joined' ? joinedDAOs : availableDAOs;
    if (currentView === 'trending') list = availableDAOs.filter(d => d.trending);
    if (currentView === 'regional') list = availableDAOs.filter(d => (d.regionalTags || []).length > 0);
    // discovery filters apply to available lists
    if (currentView !== 'joined' && discoveryFilter && discoveryFilter !== 'all') {
      switch (discoveryFilter) {
        case 'top': return list.slice().sort((a,b) => (b.supportCount||0) - (a.supportCount||0));
        case 'new': return list.filter(d => (d.memberCount || 0) < 50).slice();
        case 'funeral': return list.filter(d => (d.causeTags || []).map(t => t.toLowerCase()).includes('funeral'));
        case 'youth': return list.filter(d => (d.causeTags || []).map(t => t.toLowerCase()).includes('youth'));
        case 'nairobi': return list.filter(d => (d.regionalTags || []).map(t => t.toLowerCase()).includes('nairobi'));
        default: return list;
      }
    }
    return list;
  }, [currentView, joinedDAOs, availableDAOs, discoveryFilter]);


  // Join DAO mutation
  const joinMutation = useMutation({
    mutationFn: async (daoId: number) => {
      const response = await apiPost(`/api/v1/daos/${daoId}/join`, {});
      return response;
    },
    onSuccess: () => {
      setJoiningDaoId(null);
      queryClient.invalidateQueries({ queryKey: ["/api/v1/daos"] });
      toast({
        title: "Success",
        description: "Successfully joined the DAO!",
      });
    },
    onError: (error: Error) => {
      setJoiningDaoId(null);
      toast({
        title: "Error",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  // Leave DAO mutation
  const leaveMutation = useMutation({
    mutationFn: async (daoId: number) => {
      const response = await apiPost(`/api/v1/daos/${daoId}/leave`, {});
      return response;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/v1/daos"] });
      setLeavingDaoId(null);
      toast({
        title: "Success",
        description: "Successfully left the DAO",
      });
    },
    onError: (error: Error) => {
      setLeavingDaoId(null);
      toast({
        title: "Error",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  // Helper functions for UI properties
  function getGradientForTheme(theme: string): string {
    const gradients: Record<string, string> = {
      purple: "from-purple-600 via-pink-600 to-orange-500",
      blue: "from-blue-600 via-cyan-500 to-teal-400",
      green: "from-green-500 via-emerald-500 to-teal-500",
      pink: "from-pink-500 via-rose-500 to-red-500",
      orange: "from-orange-500 via-red-500 to-pink-500",
      teal: "from-teal-500 via-cyan-500 to-blue-500",
    };
    return gradients[theme] || gradients.purple;
  }

  function getAvatarForCategory(category?: string): string {
    const avatars: Record<string, string> = {
      development: "🏘️",
      education: "🎓",
      energy: "🌱",
      business: "💼",
      healthcare: "🏥",
      arts: "🎨",
      sports: "⚽",
      tech: "💻",
    };
    return avatars[category || 'development'] || "🏛️";
  }

  const getRoleBadge = (role: "elder" | "proposer" | "member" | null, theme: string) => {
    if (!role) return null;

    const roleConfig = {
      elder: { icon: Crown, label: "Elder", color: "from-yellow-400 to-orange-500" },
      proposer: { icon: Zap, label: "Proposer", color: "from-purple-400 to-pink-500" },
      member: { icon: Shield, label: "Member", color: "from-blue-400 to-cyan-500" }
    };

    const config = roleConfig[role] || roleConfig.member;
    const Icon = config.icon;

    return (
      <div className={`inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs font-semibold text-white bg-gradient-to-r ${config.color} shadow-lg`}>
        <Icon className="w-3 h-3" />
        {config.label}
      </div>
    );
  };

  const handleLeaveDao = async (daoId: number) => {
    // open confirm dialog
    setLeavingDaoId(daoId);
    setLeaveConfirmOpen(true);
  };

  const [leaveConfirmOpen, setLeaveConfirmOpen] = useState(false);

  const confirmLeaveDao = async () => {
    if (!leavingDaoId) return;
    leaveMutation.mutate(leavingDaoId);
  };

  const handleJoinDao = (daoId: number) => {
    setJoiningDaoId(daoId);
    joinMutation.mutate(daoId);
  };

  const handleEnterDao = (daoId: number) => {
    navigate(`/dao/${daoId}`);
  };

  if (isLoading) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 flex items-center justify-center">
        <div className="text-center">
          <Loader2 className="w-10 h-10 text-orange-500 animate-spin mx-auto mb-3" />
          <p className="text-sm text-slate-400">Loading DAOs &amp; Chamas…</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 flex items-center justify-center p-6">
        <div className="max-w-md w-full">
          <ErrorState
            title="Failed to load DAOs"
            message={error instanceof Error ? error.message : 'Unable to fetch groups'}
            onRetry={() => window.location.reload()}
          />
        </div>
      </div>
    );
  }

  const DAOCard = ({ dao, index }: { dao: DAO; index: number }) => (
    <div
      className="group relative overflow-hidden rounded-2xl bg-slate-900/90 border border-slate-800 hover:border-orange-500/40 shadow-xl transition-all duration-300"
      style={{
        animationDelay: `${index * 60}ms`,
        animation: 'fadeInUp 0.5s ease-out forwards'
      }}
    >
      <div className={`absolute inset-0 bg-gradient-to-br ${dao.gradient} opacity-5 group-hover:opacity-10 transition-opacity duration-300`} />

      {/* Trending indicator */}
      {dao.trending && (
        <div className="absolute top-3 right-3 z-10">
          <div className="flex items-center gap-1 px-2 py-1 bg-gradient-to-r from-[#FF7F3F] to-amber-500 text-slate-950 text-xs font-semibold rounded-full shadow-lg motion-safe:animate-pulse">
            <TrendingUp className="w-3 h-3" />
            Hot
          </div>
        </div>
      )}

      {/* Header */}
      <div className="relative p-6 pb-4">
        <div className="flex items-start justify-between mb-4">
          <div className="flex items-center gap-3">
            <div className={`w-14 h-14 rounded-2xl bg-gradient-to-br ${dao.gradient} flex items-center justify-center text-2xl shadow-lg transform group-hover:scale-110 transition-transform duration-300`}>
              {dao.avatar}
            </div>
            <div>
              <h3 className="text-lg font-bold text-gray-900 dark:text-white mb-1 group-hover:text-[#FF7F3F] transition-all duration-300">
                {dao.name}
              </h3>
              {getRoleBadge(
                dao.role === 'elder' || dao.role === 'proposer' || dao.role === 'member'
                  ? dao.role
                  : null,
                dao.theme || ''
              )}
            </div>
          </div>

          {dao.isJoined && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                navigate(`/dao/${dao.id}/settings`);
              }}
              aria-label={`Open ${dao.name} settings`}
              className="p-2 rounded-full bg-gray-100 dark:bg-gray-800 hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors duration-300 group"
              title="DAO Settings"
            >
              <Settings className="w-4 h-4 text-gray-600 dark:text-gray-400 group-hover:rotate-90 transition-transform duration-300" />
            </button>
          )}
        </div>

        <p className="text-gray-600 dark:text-gray-400 text-sm mb-4 line-clamp-2">
          {dao.description}
        </p>

        {/* Primary Cause - User's custom reason */}
        {dao.primaryCause && (
          <div className="mb-4 p-3 bg-gradient-to-r from-teal-50 to-cyan-50 dark:from-teal-900/20 dark:to-cyan-900/20 rounded-lg border border-teal-200 dark:border-teal-700">
            <p className="text-xs font-semibold text-teal-700 dark:text-teal-300 mb-1">💡 What we're doing this for:</p>
            <p className="text-sm text-teal-900 dark:text-teal-100 font-medium">{dao.primaryCause}</p>
          </div>
        )}

        {/* Stats with enhanced visuals */}
        <div className="grid grid-cols-3 gap-4 mb-4">
          <div className="text-center group/stat">
            <div className="flex items-center justify-center gap-1 mb-1">
              <Users className={`w-4 h-4 text-blue-500 group-hover/stat:scale-110 transition-transform duration-300`} />
              <span className="font-bold text-gray-900 dark:text-white">{dao.memberCount}</span>
            </div>
            <p className="text-xs text-gray-500 dark:text-gray-400">Members</p>
          </div>

          <div className="text-center group/stat">
            <div className="flex items-center justify-center gap-1 mb-1">
              <Wallet className={`w-4 h-4 text-green-500 group-hover/stat:scale-110 transition-transform duration-300`} />
              <span className="font-bold text-gray-900 dark:text-white">
                {dao.treasuryBalance == null
                  ? '—'
                  : `$${Number(dao.treasuryBalance).toLocaleString()}`}
              </span>
            </div>
            <p className="text-xs text-gray-500 dark:text-gray-400">Treasury</p>
          </div>

          <div className="text-center group/stat">
            <div className="flex items-center justify-center gap-1 mb-1">
              <TrendingUp className={`w-4 h-4 text-purple-500 group-hover/stat:scale-110 transition-transform duration-300`} />
              <span className="font-bold text-gray-900 dark:text-white">+{dao.growthRate}%</span>
            </div>
            <p className="text-xs text-gray-500 dark:text-gray-400">Growth</p>
          </div>
        </div>

        {/* Tags & Location */}
        <div className="flex flex-wrap gap-1 mb-3">
          {dao.regionalTags?.map((tag: string) => (
            <Badge key={tag} variant="outline" className="text-xs bg-blue-50 dark:bg-blue-900">
              📍 {tag}
            </Badge>
          ))}
          {dao.causeTags?.slice(0, 2).map((tag: string) => (
            <Badge key={tag} variant="outline" className="text-xs bg-purple-50 dark:bg-purple-900">
              #{tag}
            </Badge>
          ))}
        </div>

        {/* Featured Message / Social Support */}
        {dao.featuredMessage && (
          <div className="mb-3 p-2 bg-gradient-to-r from-orange-50 to-pink-50 dark:from-orange-900 dark:to-pink-900 rounded-lg border border-orange-200 dark:border-orange-700">
            <p className="text-xs italic text-gray-700 dark:text-gray-300">"{dao.featuredMessage}"</p>
          </div>
        )}

        {/* Recent activity */}
        <div className="flex items-center gap-2 mb-4 p-2 bg-gray-50 dark:bg-gray-800 rounded-lg">
          <div className="w-2 h-2 bg-green-500 rounded-full animate-pulse"></div>
          <span className="text-xs text-gray-600 dark:text-gray-400">{dao.recentActivity}</span>
        </div>

        {/* Social Reactions Preview */}
        {dao.enableSocialReactions && typeof dao.supportCount === 'number' && dao.supportCount > 0 && (
          <div className="mb-3 flex items-center gap-2 text-xs text-gray-600 dark:text-gray-400">
            <Heart className="w-3 h-3 text-red-500 fill-red-500" />
            <span>{dao.supportCount} people showing support</span>
          </div>
        )}

        {/* Action buttons */}
        {dao.isJoined ? (
          <div className="flex flex-col gap-2">
              <Button
                onClick={() => handleEnterDao(dao.id)}
                className={`w-full bg-gradient-to-r ${dao.gradient} text-white py-3 rounded-xl font-semibold hover:shadow-lg transform hover:scale-105 transition-all duration-300 flex items-center justify-center gap-2 group/btn`}
              >
              <ArrowUpRight className="w-4 h-4 group-hover/btn:translate-x-1 transition-transform duration-300" />
              Enter DAO
              <Sparkles className="w-4 h-4 group-hover/btn:rotate-12 transition-transform duration-300" />
            </Button>
            <Button
              className="w-full bg-gradient-to-r from-red-500 to-pink-500 text-white py-3 rounded-xl font-semibold hover:shadow-lg transform hover:scale-105 transition-all duration-300 disabled:opacity-50 disabled:transform-none"
              disabled={leavingDaoId === dao.id && leaveMutation.isPending}
              onClick={() => handleLeaveDao(dao.id)}
            >
              {leavingDaoId === dao.id && leaveMutation.isPending ? (
                <div className="flex items-center justify-center gap-2">
                  <Loader className="w-4 h-4 animate-spin" />
                  Leaving...
                </div>
              ) : (
                "Leave DAO"
              )}
            </Button>
          </div>
        ) : (
          <Button
            onClick={() => handleJoinDao(dao.id)}
            disabled={joiningDaoId === dao.id}
            className={`w-full bg-gradient-to-r ${dao.gradient} text-white py-3 rounded-xl font-semibold hover:shadow-lg transform hover:scale-105 transition-all duration-300 flex items-center justify-center gap-2 group/btn disabled:opacity-50 disabled:transform-none`}
          >
            {joiningDaoId === dao.id ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Joining...
              </>
            ) : (
              <>
                <Plus className="w-4 h-4 group-hover/btn:rotate-90 transition-transform duration-300" />
                Join DAO
                <Heart className="w-4 h-4 group-hover/btn:scale-110 transition-transform duration-300" />
              </>
            )}
          </Button>
        )}
      </div>
    </div>
  );

  // Confirm dialog for leaving DAO
  const LeaveConfirm = (
    <ConfirmDialog
      open={leaveConfirmOpen}
      onClose={() => setLeaveConfirmOpen(false)}
      title="Leave DAO"
      description="Are you sure you want to leave this DAO? Past contributions are not refunded."
      confirmLabel="Leave"
      cancelLabel="Cancel"
      onConfirm={confirmLeaveDao}
    />
  );

  return (
    <Shell>
    <div className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 text-white">
      {joinedDAOs.length > 0 && (
        <DaoOnboardingTour
          daoId={joinedDAOs[0].id.toString()}
          userRole={joinedDAOs.length ? 'member' : 'creator'}
        />
      )}

      <div className="relative max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {/* Header */}
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between mb-8">
          <div className="space-y-1.5 min-w-0">
            <h1 className="text-3xl sm:text-4xl font-bold text-white">
              DAOs &amp; Chamas
            </h1>
            <p className="text-slate-400 text-sm sm:text-base">
              Save together, invest together, and govern shared treasuries on-chain
            </p>
            <div className="flex items-center gap-2 text-xs text-emerald-400">
              <Shield className="w-3.5 h-3.5" />
              <span>Non-custodial smart contract treasuries &amp; multisig approvals</span>
            </div>
          </div>

          <Button
            onClick={() => navigate('/create-dao')}
            className="bg-gradient-to-r from-orange-500 to-amber-600 hover:from-orange-600 hover:to-amber-700 text-white font-semibold px-6 py-3 rounded-xl shadow-lg shadow-orange-500/20"
          >
            <Plus className="w-4 h-4 mr-2" />
            Create DAO / Chama
          </Button>
        </div>

        {/* Tabs with discovery filters */}
        <div className="space-y-4 mb-8">
          <div className="flex items-center gap-2 p-1.5 bg-slate-900 border border-slate-800 rounded-xl w-fit max-w-full overflow-x-auto">
            {[ 
              { key: "joined", label: `My Groups (${joinedDAOs.length})`, icon: Shield },
              { key: "available", label: `Discover (${availableDAOs.length})`, icon: Eye },
              { key: "trending", label: "Popular", icon: TrendingUp },
              { key: "regional", label: "Near Me", icon: Globe }
            ].map(({ key, label, icon: Icon }) => (
              <button
                key={key}
                onClick={() => {
                  setActiveTab(key);
                  navigate(`${window.location.pathname}#${key}`);
                }}
                className={`flex flex-shrink-0 items-center gap-2 whitespace-nowrap px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                  currentView === key
                    ? 'bg-orange-500 text-white'
                    : 'text-slate-400 hover:bg-slate-800 hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4" />
                {label}
              </button>
            ))}
          </div>

          {/* Discovery Feed Filters - shown only on discover/trending/regional tabs */}
          {(currentView === 'available' || currentView === 'trending' || currentView === 'regional') && (
            <div className="flex flex-wrap gap-2 items-center">
              <span className="text-sm text-gray-600 dark:text-gray-400 font-medium">Filter by:</span>
              <Button variant="outline" size="sm" className="gap-2" onClick={() => setDiscoveryFilter('top')}>
                <Trophy className="w-3 h-3" />
                Top Fundraisers
              </Button>
              <Button variant="outline" size="sm" className="gap-2" onClick={() => setDiscoveryFilter('new')}>
                <Users className="w-3 h-3" />
                New This Week
              </Button>
              <Button variant="outline" size="sm" className="gap-2" onClick={() => setDiscoveryFilter('funeral')}>
                <Heart className="w-3 h-3" />
                #FuneralFund
              </Button>
              <Button variant="outline" size="sm" className="gap-2" onClick={() => setDiscoveryFilter('youth')}>
                <Zap className="w-3 h-3" />
                #YouthEmpowerment
              </Button>
              <Button variant="outline" size="sm" className="gap-2" onClick={() => setDiscoveryFilter('nairobi')}>
                <Globe className="w-3 h-3" />
                Nairobi
              </Button>
              <Button variant="outline" size="sm" className="gap-2" onClick={() => setDiscoveryFilter('all')}>
                Clear
              </Button>
            </div>
          )}
        </div>

        {/* DAOs Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8">
          {displayedDaos.map((dao, index) => (
            <DAOCard key={dao.id} dao={dao} index={index} />
          ))}
        </div>

        {/* Clean Fintech Empty State */}
        {displayedDaos.length === 0 && (
          <EmptyState
            title={currentView === 'joined' ? 'No DAOs joined yet' : 'No DAOs available in this view'}
            description={
              currentView === 'joined'
                ? 'Create your own Chama or DAO, or switch to Discover to join an existing community treasury.'
                : 'Be the first to launch a DAO or Chama in this category.'
            }
            actionLabel={currentView === 'joined' ? 'Discover DAOs' : 'Create DAO'}
            onAction={() => {
              if (currentView === 'joined') {
                setActiveTab('available');
                navigate(`${window.location.pathname}#available`);
              } else {
                navigate('/create-dao');
              }
            }}
          />
        )}
        {LeaveConfirm}
      </div>

  <style>{`
        @keyframes fadeInUp {
          from {
            opacity: 0;
            transform: translateY(30px);
          }
          to {
            opacity: 1;
            transform: translateY(0);
          }
        }

        @keyframes blob {
          0%, 100% { transform: translate(0, 0) scale(1); }
          33% { transform: translate(30px, -50px) scale(1.1); }
          66% { transform: translate(-20px, 20px) scale(0.9); }
        }

        .animate-blob {
          animation: blob 7s infinite;
        }

        .animation-delay-2000 {
          animation-delay: 2s;
        }

        .animation-delay-4000 {
          animation-delay: 4s;
        }

        .line-clamp-2 {
          display: -webkit-box;
          -webkit-line-clamp: 2;
          -webkit-box-orient: vertical;
          overflow: hidden;
        }
      `}</style>
    </div>
    </Shell>
  );
}