import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import {
  Award,
  Calendar,
  CheckCircle2,
  Crown,
  Link2,
  LogOut,
  Mail,
  MessageCircle,
  Search,
  Settings,
  ShieldCheck,
  Star,
  Target,
  TrendingUp,
  UserMinus,
  UserPlus,
  Users,
  Wallet,
  Zap,
} from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAuth } from '@/hooks/useAuth';
import { useToast } from '@/hooks/use-toast';
import { authClient } from '@/utils/authClient';
import { Money } from '@/components/ui/money';
import { EmptyState, ErrorState } from '@/components/ui/fintech-states';

interface FollowUser {
  id: string;
  username?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  profileImageUrl?: string | null;
  roles?: string | null;
}

interface ProfileData {
  user: {
    id: string;
    username?: string | null;
    firstName?: string | null;
    lastName?: string | null;
    email?: string | null;
    phone?: string | null;
    walletAddress?: string | null;
    role?: string;
    roles?: string;
    joinedAt?: string;
    profilePicture?: string | null;
    profileImageUrl?: string | null;
    authProviders?: string[];
    signInMethod?: string | null;
    telegramUsername?: string | null;
    telegramLinked?: boolean;
  };
  contributionStats: {
    totalContributions: number;
    monthlyContributions: number;
    currentStreak: number;
  };
  contributions: Array<{
    id: string | number;
    purpose?: string;
    amount: string;
    currency: string;
    createdAt: string;
  }>;
  recentActivities?: Array<{
    id: string;
    type?: string;
    description?: string;
    points?: number;
    createdAt: string;
  }>;
  votingTokenBalance: number;
}

export default function Profile() {
  const navigate = useNavigate();
  const { user: authUser, logout } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [memberSearch, setMemberSearch] = useState('');

  const {
    data: profileData,
    isLoading,
    error,
    refetch,
  } = useQuery<ProfileData>({
    queryKey: ['/api/profile'],
    queryFn: async () => authClient.get<ProfileData>('/api/profile'),
    enabled: !!authUser,
    staleTime: 60_000,
  });

  const user = (profileData?.user || authUser || {}) as ProfileData['user'];
  const userId = user?.id;

  const { data: followers = [] } = useQuery<FollowUser[]>({
    queryKey: ['profile-followers', userId],
    queryFn: async () => {
      const res = await authClient.get<any>(`/api/user-follows/${userId}/followers`);
      return Array.isArray(res) ? res : [];
    },
    enabled: !!userId,
  });

  const { data: following = [] } = useQuery<FollowUser[]>({
    queryKey: ['profile-following', userId],
    queryFn: async () => {
      const res = await authClient.get<any>(`/api/user-follows/${userId}/following`);
      return Array.isArray(res) ? res : [];
    },
    enabled: !!userId,
  });

  const { data: discoveredMembers = [] } = useQuery<FollowUser[]>({
    queryKey: ['discover-members', memberSearch],
    queryFn: async () => {
      const res = await authClient.get<any>(
        `/api/user-follows/discover/members?q=${encodeURIComponent(memberSearch)}`
      );
      return Array.isArray(res?.members) ? res.members : [];
    },
    enabled: !!userId,
  });

  const { data: cexAccounts = [] } = useQuery<any[]>({
    queryKey: ['profile-cex-accounts'],
    queryFn: async () => {
      try {
        const res = await authClient.get<any>('/api/v1/yuki/exchanges/accounts');
        return Array.isArray(res?.data) ? res.data : Array.isArray(res) ? res : [];
      } catch {
        return [];
      }
    },
    enabled: !!userId,
  });

  const followMutation = useMutation({
    mutationFn: async (targetUserId: string) =>
      authClient.post(`/api/user-follows/follow/${targetUserId}`, {}),
    onSuccess: () => {
      toast({ title: 'Followed member' });
      void qc.invalidateQueries({ queryKey: ['profile-following', userId] });
      void qc.invalidateQueries({ queryKey: ['profile-followers', userId] });
    },
    onError: (err: Error) => {
      toast({ title: 'Could not follow', description: err.message, variant: 'destructive' });
    },
  });

  const unfollowMutation = useMutation({
    mutationFn: async (targetUserId: string) =>
      authClient.delete(`/api/user-follows/unfollow/${targetUserId}`),
    onSuccess: () => {
      toast({ title: 'Unfollowed member' });
      void qc.invalidateQueries({ queryKey: ['profile-following', userId] });
      void qc.invalidateQueries({ queryKey: ['profile-followers', userId] });
    },
    onError: (err: Error) => {
      toast({ title: 'Could not unfollow', description: err.message, variant: 'destructive' });
    },
  });

  const followingSet = new Set(following.map((f) => f.id));

  if (isLoading) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center">
        <div className="text-center">
          <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-orange-500 mx-auto" />
          <p className="mt-3 text-sm text-slate-400">Loading profile…</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-screen bg-slate-950 p-6 flex items-center justify-center">
        <div className="max-w-md w-full">
          <ErrorState
            title="Failed to load profile"
            message={error instanceof Error ? error.message : 'Unable to fetch profile'}
            onRetry={() => void refetch()}
          />
        </div>
      </div>
    );
  }

  const displayName =
    [user.firstName, user.lastName].filter(Boolean).join(' ').trim() ||
    (user.username ? `@${user.username}` : '') ||
    user.email ||
    'Mtaa Member';

  const avatarLetter = (user.firstName?.[0] || user.username?.[0] || user.email?.[0] || 'M').toUpperCase();
  const roleLabel = user.role || user.roles || 'member';
  const contributionStats = profileData?.contributionStats || {
    totalContributions: 0,
    monthlyContributions: 0,
    currentStreak: 0,
  };
  const contributions = profileData?.contributions || [];
  const recentActivities = profileData?.recentActivities || [];

  const getRoleBadge = (role: string) => {
    const r = role.toLowerCase();
    if (r.includes('elder')) {
      return (
        <Badge className="bg-amber-500/20 text-amber-300 border border-amber-500/40">
          <Crown className="w-3 h-3 mr-1" /> Elder
        </Badge>
      );
    }
    if (r.includes('proposer')) {
      return (
        <Badge className="bg-purple-500/20 text-purple-300 border border-purple-500/40">
          <Star className="w-3 h-3 mr-1" /> Proposer
        </Badge>
      );
    }
    return (
      <Badge className="bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">
        <Users className="w-3 h-3 mr-1" /> Member
      </Badge>
    );
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 text-white py-8 px-4 sm:px-6">
      <div className="max-w-6xl mx-auto space-y-6">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-3xl font-bold text-white">Profile</h1>
            <p className="text-sm text-slate-400">Identity, linked accounts, network follows, and DAO activity</p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              onClick={() => navigate('/settings')}
              className="border-slate-700 text-slate-200 hover:bg-slate-800"
            >
              <Settings className="mr-2 h-4 w-4" />
              Edit in Settings
            </Button>
            <Button
              variant="outline"
              onClick={() => logout()}
              className="border-rose-500/40 text-rose-300 hover:bg-rose-500/10"
            >
              <LogOut className="mr-2 h-4 w-4" />
              Logout
            </Button>
          </div>
        </div>

        {/* Profile Identity Card */}
        <Card className="bg-slate-900/90 border-slate-800">
          <CardContent className="p-6">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
              <div className="flex items-center gap-5">
                <Avatar className="w-20 h-20 border-2 border-orange-500/40">
                  <AvatarImage src={user.profileImageUrl ?? user.profilePicture ?? undefined} alt={displayName} />
                  <AvatarFallback className="text-2xl font-bold bg-gradient-to-br from-orange-500 to-amber-600 text-white">
                    {avatarLetter}
                  </AvatarFallback>
                </Avatar>

                <div>
                  <div className="flex flex-wrap items-center gap-2.5 mb-1">
                    <h2 className="text-2xl font-bold text-white">{displayName}</h2>
                    {getRoleBadge(roleLabel)}
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-sm text-slate-400 mb-3">
                    {user.username ? <span className="text-orange-300 font-medium">@{user.username}</span> : null}
                    {user.email ? <span>{user.email}</span> : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-4 text-xs text-slate-400">
                    <span className="inline-flex items-center gap-1.5">
                      <Calendar className="w-3.5 h-3.5" />
                      Joined {user.joinedAt ? new Date(user.joinedAt).toLocaleDateString() : 'Recently'}
                    </span>
                    <span className="text-white font-medium">
                      {followers.length} <span className="text-slate-400 font-normal">Followers</span>
                    </span>
                    <span className="text-white font-medium">
                      {following.length} <span className="text-slate-400 font-normal">Following</span>
                    </span>
                  </div>
                </div>
              </div>

              {/* Quick Linked Accounts Summary */}
              <div className="flex flex-wrap gap-2">
                <Badge variant="outline" className="border-slate-700 text-slate-200">
                  <ShieldCheck className="w-3 h-3 mr-1 text-emerald-400" />
                  Sign-in: {user.signInMethod || (user.email ? 'email' : 'wallet')}
                </Badge>
                {user.walletAddress && (
                  <Badge variant="outline" className="border-slate-700 text-slate-200 font-mono">
                    <Wallet className="w-3 h-3 mr-1 text-orange-400" />
                    {user.walletAddress.slice(0, 6)}…{user.walletAddress.slice(-4)}
                  </Badge>
                )}
                {user.telegramLinked || user.telegramUsername ? (
                  <Badge variant="outline" className="border-sky-500/40 text-sky-300">
                    <MessageCircle className="w-3 h-3 mr-1" />
                    Telegram {user.telegramUsername ? `@${user.telegramUsername}` : 'Linked'}
                  </Badge>
                ) : null}
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Stats Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <Card className="bg-slate-900/90 border-slate-800 p-4">
            <div className="flex items-center justify-between text-xs text-slate-400 mb-1">
              <span>Total Contributions</span>
              <TrendingUp className="h-4 w-4 text-emerald-400" />
            </div>
            <Money amount={contributionStats.totalContributions} currency="USD" size="xl" className="text-white" />
          </Card>

          <Card className="bg-slate-900/90 border-slate-800 p-4">
            <div className="flex items-center justify-between text-xs text-slate-400 mb-1">
              <span>Monthly Contributions</span>
              <Calendar className="h-4 w-4 text-orange-400" />
            </div>
            <Money amount={contributionStats.monthlyContributions} currency="USD" size="xl" className="text-white" />
          </Card>

          <Card className="bg-slate-900/90 border-slate-800 p-4">
            <div className="flex items-center justify-between text-xs text-slate-400 mb-1">
              <span>Day Streak</span>
              <Target className="h-4 w-4 text-amber-400" />
            </div>
            <p className="text-2xl font-bold text-white tabular-nums">{contributionStats.currentStreak}</p>
          </Card>

          <Card className="bg-slate-900/90 border-slate-800 p-4">
            <div className="flex items-center justify-between text-xs text-slate-400 mb-1">
              <span>Voting Power</span>
              <Award className="h-4 w-4 text-purple-400" />
            </div>
            <p className="text-2xl font-bold text-white tabular-nums">{profileData?.votingTokenBalance || 0}</p>
          </Card>
        </div>

        {/* Linked Accounts + Follows Management + Activity */}
        <Tabs defaultValue="follows" className="space-y-4">
          <TabsList className="bg-slate-900 border border-slate-800">
            <TabsTrigger value="follows">Follows &amp; Network ({followers.length + following.length})</TabsTrigger>
            <TabsTrigger value="linked">Linked Accounts</TabsTrigger>
            <TabsTrigger value="activity">Recent Activity</TabsTrigger>
          </TabsList>

          {/* Follows & Network Management */}
          <TabsContent value="follows" className="space-y-4">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* Following & Followers */}
              <Card className="bg-slate-900/90 border-slate-800">
                <CardHeader>
                  <CardTitle className="text-lg text-white">Following ({following.length})</CardTitle>
                  <CardDescription className="text-slate-400">Members you follow across MtaaDAO</CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  {following.length === 0 ? (
                    <EmptyState
                      title="Not following anyone yet"
                      description="Search members on the right to follow traders, treasurers, and DAO builders."
                    />
                  ) : (
                    following.map((f) => (
                      <div
                        key={f.id}
                        className="flex items-center justify-between p-3 rounded-lg bg-slate-950/60 border border-slate-800"
                      >
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-white truncate">
                            {[f.firstName, f.lastName].filter(Boolean).join(' ') || `@${f.username || 'member'}`}
                          </p>
                          <p className="text-xs text-slate-400 truncate">
                            {f.username ? `@${f.username}` : f.email}
                          </p>
                        </div>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={unfollowMutation.isPending}
                          onClick={() => unfollowMutation.mutate(f.id)}
                          className="border-slate-700 text-slate-300 hover:bg-rose-500/10 hover:text-rose-300"
                        >
                          <UserMinus className="w-3.5 h-3.5 mr-1" /> Unfollow
                        </Button>
                      </div>
                    ))
                  )}

                  <div className="pt-4 border-t border-slate-800">
                    <h4 className="text-sm font-semibold text-white mb-2">Followers ({followers.length})</h4>
                    {followers.length === 0 ? (
                      <p className="text-xs text-slate-400">No followers yet.</p>
                    ) : (
                      <div className="space-y-2">
                        {followers.map((f) => (
                          <div
                            key={f.id}
                            className="flex items-center justify-between p-2.5 rounded-lg bg-slate-950/40 border border-slate-800/80"
                          >
                            <span className="text-sm text-slate-200 truncate">
                              {[f.firstName, f.lastName].filter(Boolean).join(' ') || `@${f.username || 'member'}`}
                            </span>
                            {!followingSet.has(f.id) && (
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => followMutation.mutate(f.id)}
                                className="text-orange-300 hover:bg-orange-500/10"
                              >
                                <UserPlus className="w-3.5 h-3.5 mr-1" /> Follow back
                              </Button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </CardContent>
              </Card>

              {/* Discover Members */}
              <Card className="bg-slate-900/90 border-slate-800">
                <CardHeader>
                  <CardTitle className="text-lg text-white">Discover Members</CardTitle>
                  <CardDescription className="text-slate-400">Search by username or name to follow</CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="flex items-center gap-2 bg-slate-950 border border-slate-800 rounded-lg px-3 py-1.5">
                    <Search className="w-4 h-4 text-slate-400" />
                    <Input
                      value={memberSearch}
                      onChange={(e) => setMemberSearch(e.target.value)}
                      placeholder="Search @username or name..."
                      className="border-0 bg-transparent text-white focus-visible:ring-0 p-0 h-8"
                    />
                  </div>

                  <div className="space-y-2.5 max-h-80 overflow-y-auto">
                    {discoveredMembers.length === 0 ? (
                      <p className="text-xs text-slate-400 text-center py-6">No matching members found.</p>
                    ) : (
                      discoveredMembers.map((m) => {
                        const isFollowing = followingSet.has(m.id);
                        return (
                          <div
                            key={m.id}
                            className="flex items-center justify-between p-3 rounded-lg bg-slate-950/60 border border-slate-800"
                          >
                            <div className="min-w-0">
                              <p className="text-sm font-medium text-white truncate">
                                {[m.firstName, m.lastName].filter(Boolean).join(' ') || `@${m.username || 'member'}`}
                              </p>
                              <p className="text-xs text-slate-400 truncate">
                                {m.username ? `@${m.username}` : 'Mtaa Member'}
                              </p>
                            </div>
                            {isFollowing ? (
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => unfollowMutation.mutate(m.id)}
                                className="border-slate-700 text-slate-300"
                              >
                                Following
                              </Button>
                            ) : (
                              <Button
                                size="sm"
                                onClick={() => followMutation.mutate(m.id)}
                                className="bg-orange-500 hover:bg-orange-600 text-white"
                              >
                                <UserPlus className="w-3.5 h-3.5 mr-1" /> Follow
                              </Button>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </CardContent>
              </Card>
            </div>
          </TabsContent>

          {/* Linked Accounts */}
          <TabsContent value="linked">
            <Card className="bg-slate-900/90 border-slate-800">
              <CardHeader>
                <CardTitle className="text-lg text-white flex items-center gap-2">
                  <Link2 className="w-5 h-5 text-orange-400" /> Linked Accounts &amp; Integrations
                </CardTitle>
                <CardDescription className="text-slate-400">
                  Manage your connected wallet, Telegram, OAuth providers, and CEX API accounts
                </CardDescription>
              </CardHeader>
              <CardContent className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800 flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <Mail className="w-5 h-5 text-sky-400" />
                    <div>
                      <p className="text-sm font-medium text-white">Primary Email</p>
                      <p className="text-xs text-slate-400">{user.email || 'Not set'}</p>
                    </div>
                  </div>
                  <Badge variant="outline" className="border-emerald-500/30 text-emerald-300">
                    <CheckCircle2 className="w-3 h-3 mr-1" /> Active
                  </Badge>
                </div>

                <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800 flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <Wallet className="w-5 h-5 text-orange-400" />
                    <div>
                      <p className="text-sm font-medium text-white">Mtaa / Web3 Wallet</p>
                      <p className="text-xs text-slate-400 font-mono">
                        {user.walletAddress ? `${user.walletAddress.slice(0, 8)}…${user.walletAddress.slice(-6)}` : 'Not linked'}
                      </p>
                    </div>
                  </div>
                  <Button size="sm" variant="outline" onClick={() => navigate('/wallet')} className="border-slate-700 text-slate-200">
                    Manage
                  </Button>
                </div>

                <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800 flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <MessageCircle className="w-5 h-5 text-sky-400" />
                    <div>
                      <p className="text-sm font-medium text-white">Telegram Bot &amp; Alerts</p>
                      <p className="text-xs text-slate-400">
                        {user.telegramLinked || user.telegramUsername
                          ? `Linked ${user.telegramUsername ? `(@${user.telegramUsername})` : ''}`
                          : 'Not linked'}
                      </p>
                    </div>
                  </div>
                  <Button size="sm" variant="outline" onClick={() => navigate('/trading')} className="border-slate-700 text-slate-200">
                    Configure
                  </Button>
                </div>

                <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800 flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <Zap className="w-5 h-5 text-amber-400" />
                    <div>
                      <p className="text-sm font-medium text-white">CEX Exchange Accounts</p>
                      <p className="text-xs text-slate-400">{cexAccounts.length} exchange connection(s)</p>
                    </div>
                  </div>
                  <Button size="sm" variant="outline" onClick={() => navigate('/trading')} className="border-slate-700 text-slate-200">
                    Open YUKI
                  </Button>
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          {/* Activity */}
          <TabsContent value="activity">
            <Card className="bg-slate-900/90 border-slate-800">
              <CardHeader className="flex flex-row items-center justify-between">
                <div>
                  <CardTitle className="text-lg text-white">Recent Profile &amp; Contribution Activity</CardTitle>
                  <CardDescription className="text-slate-400">Contributions and account milestones</CardDescription>
                </div>
                <Button size="sm" variant="outline" onClick={() => navigate('/activity')} className="border-slate-700 text-slate-200">
                  Full Activity Feed
                </Button>
              </CardHeader>
              <CardContent className="space-y-3">
                {contributions.length === 0 && recentActivities.length === 0 ? (
                  <EmptyState
                    title="No recent contributions or activity"
                    description="Your DAO contributions, follows, and account events will show up here."
                    actionLabel="View Full Activity"
                    onAction={() => navigate('/activity')}
                  />
                ) : (
                  <>
                    {contributions.slice(0, 6).map((c) => (
                      <div key={c.id} className="flex items-center justify-between p-3 rounded-lg bg-slate-950/60 border border-slate-800">
                        <div>
                          <p className="text-sm font-medium text-white">Contribution — {c.purpose || 'General Fund'}</p>
                          <p className="text-xs text-slate-400">{new Date(c.createdAt).toLocaleString()}</p>
                        </div>
                        <Money amount={c.amount} currency={c.currency || 'cUSD'} direction="in" size="sm" />
                      </div>
                    ))}
                    {recentActivities.slice(0, 6).map((a) => (
                      <div key={a.id} className="flex items-center justify-between p-3 rounded-lg bg-slate-950/40 border border-slate-800/80">
                        <div>
                          <p className="text-sm text-slate-200">{a.description || a.type || 'Activity'}</p>
                          <p className="text-xs text-slate-400">{new Date(a.createdAt).toLocaleString()}</p>
                        </div>
                        {typeof a.points === 'number' && a.points > 0 && (
                          <Badge className="bg-emerald-500/15 text-emerald-300 border-emerald-500/30">+{a.points} pts</Badge>
                        )}
                      </div>
                    ))}
                  </>
                )}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </div>
    </div>
  );
}
