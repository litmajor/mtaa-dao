import React, { useState, useEffect } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { authClient } from '@/utils/authClient';
import { useAuth } from '@/contexts/auth-context';
import { useDaoContext } from '@/contexts/dao-context';
import { Shield, Users, Mail, Trash2, Edit2 } from 'lucide-react';
import InvitationManagement from '@/components/InvitationManagement';
import ConfirmDialog from '@/components/ConfirmDialog';
import { WorkspaceHeader } from '@/components/layouts/WorkspaceHeader';
import { EmptyState, ErrorState, LoadingState, UnauthorizedState } from '@/components/ui/fintech-states';

interface Member {
  id: string;
  userId: string;
  daoId: string;
  role: string;
  joinedAt: string;
  contributions?: number;
  status: 'active' | 'inactive';
  user?: {
    name: string;
    email: string;
    avatar?: string;
  };
}

export default function DAOMembersPage() {
  const navigate = useNavigate();
  const { id: daoId } = useParams<{ id: string }>();
  const { identityTransition: { userId, identityGeneration, isTransitionSettled } } = useAuth();
  const { daos, membershipState } = useDaoContext();
  const isAuthorizedDao =
    Boolean(daoId) &&
    membershipState.status === 'ready' &&
    daos.some((d) => d.id === daoId);
  const [members, setMembers] = useState<Member[]>([]);
  const [loading, setLoading] = useState(true);
  const [isAdmin, setIsAdmin] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [daoName, setDaoName] = useState('');
  const [memberToRemove, setMemberToRemove] = useState<Member | null>(null);

  useEffect(() => {
    setMembers([]);
    setIsAdmin(false);
    setDaoName('');
    setError(null);

    if (!daoId || !isTransitionSettled || !userId || !isAuthorizedDao) {
      setLoading(!isTransitionSettled || membershipState.status === 'loading');
      return;
    }

    let isMounted = true;
    const controller = new AbortController();
    const encodedDaoId = encodeURIComponent(daoId);

    const loadAll = async () => {
      try {
        setLoading(true);
        const [membersData, dao, user] = await Promise.all([
          authClient.get(`/api/dao/${encodedDaoId}/members`, { signal: controller.signal }),
          authClient.get(`/api/dao/${encodedDaoId}`, { signal: controller.signal }),
          authClient.get('/api/user/profile', { signal: controller.signal }),
        ]);

        if (!isMounted || controller.signal.aborted) return;
        setMembers(Array.isArray(membersData) ? membersData : []);
        setDaoName(dao?.name || '');
        setIsAdmin(
          dao?.creatorId === user?.id ||
          Boolean(dao?.members?.some((m: any) => m.userId === user?.id && m.role === 'admin')),
        );
        setError(null);
      } catch (err) {
        if (!isMounted || controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'Failed to load members');
      } finally {
        if (isMounted && !controller.signal.aborted) {
          setLoading(false);
        }
      }
    };

    void loadAll();
    return () => {
      isMounted = false;
      controller.abort();
    };
  }, [daoId, identityGeneration, isAuthorizedDao, isTransitionSettled, membershipState.status, userId]);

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
        <LoadingState label="Loading members..." />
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

  const handleRemoveMember = async () => {
    if (!memberToRemove) return;
    const targetId = memberToRemove.id;
    setMemberToRemove(null);

    try {
      await authClient.delete(`/api/dao/${daoId}/members/${targetId}`);
      setMembers(members.filter(m => m.id !== targetId));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove member');
    }
  };

  const handleChangeRole = async (memberId: string, newRole: string) => {
    try {
      await authClient.put(`/api/dao/${daoId}/members/${memberId}/role`, { role: newRole });

      setMembers(
        members.map(m =>
          m.id === memberId ? { ...m, role: newRole } : m
        )
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update role');
    }
  };

  const activeMembers = members.filter(m => m.status === 'active');
  const inactiveMembers = members.filter(m => m.status === 'inactive');

  const getRoleBadgeColor = (role: string) => {
    const colors: { [key: string]: string } = {
      admin: 'bg-purple-600',
      elder: 'bg-blue-600',
      treasurer: 'bg-green-600',
      proposer: 'bg-orange-600',
      member: 'bg-gray-600'
    };
    return colors[role] || 'bg-gray-600';
  };

  if (!daoId) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="animate-spin w-6 h-6 border-2 border-teal-500 border-t-transparent rounded-full"></div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6 px-4 py-6 sm:px-6">
      <WorkspaceHeader
        environment="okedi"
        title="Community members"
        description={daoName ? `Manage roles and invitations for ${daoName}.` : 'Manage community members, roles, and invitations.'}
      />

      <Tabs defaultValue="members" className="w-full space-y-6">
        <TabsList className="grid w-full grid-cols-2">
          <TabsTrigger value="members" className="flex items-center gap-2">
            <Users className="w-4 h-4" aria-hidden="true" />
            Members ({activeMembers.length})
          </TabsTrigger>
          <TabsTrigger value="invitations" className="flex items-center gap-2">
            <Mail className="w-4 h-4" aria-hidden="true" />
            Invitations
          </TabsTrigger>
        </TabsList>

        {/* Members Tab */}
        <TabsContent value="members" className="space-y-6">
          {loading ? (
            <Card>
              <CardContent className="flex items-center justify-center p-8">
                <LoadingState label="Loading members..." />
              </CardContent>
            </Card>
          ) : (
            <>
              {/* Active Members */}
              <div>
                <h2 className="text-lg font-semibold mb-4 text-foreground">Active Members</h2>
                {activeMembers.length === 0 ? (
                  <EmptyState
                    title="No active members yet"
                    description="Invite members to start collaborating in this community."
                  />
                ) : (
                  <div className="grid gap-3">
                    {activeMembers.map(member => (
                      <Card key={member.id} className="hover:shadow-md transition">
                        <CardContent className="p-4">
                          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                            <div className="flex items-center gap-4 flex-1 min-w-0">
                              {member.user?.avatar ? (
                                <img
                                  src={member.user.avatar}
                                  alt={member.user.name}
                                  className="w-10 h-10 rounded-full shrink-0"
                                />
                              ) : (
                                <div className="w-10 h-10 rounded-full bg-gradient-to-br from-teal-400 to-teal-600 flex items-center justify-center text-white font-bold shrink-0">
                                  {member.user?.name?.charAt(0) || 'U'}
                                </div>
                              )}
                              <div className="flex-1 min-w-0">
                                <p className="font-semibold text-foreground truncate">{member.user?.name || 'Unknown'}</p>
                                <p className="text-sm text-muted-foreground truncate">{member.user?.email}</p>
                                <p className="text-xs text-muted-foreground/80 mt-1">
                                  Joined {new Date(member.joinedAt).toLocaleDateString()}
                                </p>
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-2 sm:gap-3 shrink-0">
                              <Badge className={`${getRoleBadgeColor(member.role)} text-white`}>
                                {member.role}
                              </Badge>

                              {isAdmin && (
                                <>
                                  <select
                                    title="Member Role"
                                    aria-label={`Role for ${member.user?.name || 'member'}`}
                                    value={member.role}
                                    onChange={(e) => handleChangeRole(member.id, e.target.value)}
                                    className="min-h-10 px-2.5 py-1 border border-border bg-background text-foreground rounded-md text-sm"
                                  >
                                    <option value="member">Member</option>
                                    <option value="proposer">Proposer</option>
                                    <option value="treasurer">Treasurer</option>
                                    <option value="elder">Elder</option>
                                  </select>

                                  <Button
                                    size="icon"
                                    variant="ghost"
                                    className="min-h-10 min-w-10 text-destructive hover:text-destructive"
                                    aria-label={`Remove ${member.user?.name || 'member'}`}
                                    onClick={() => setMemberToRemove(member)}
                                  >
                                    <Trash2 className="w-4 h-4" aria-hidden="true" />
                                  </Button>
                                </>
                              )}
                            </div>
                          </div>
                        </CardContent>
                      </Card>
                    ))}
                  </div>
                )}
              </div>

              {/* Inactive Members */}
              {inactiveMembers.length > 0 && (
                <div>
                  <h2 className="text-lg font-semibold mb-4 text-foreground">Inactive Members</h2>
                  <div className="grid gap-3">
                    {inactiveMembers.map(member => (
                      <Card key={member.id} className="opacity-75">
                        <CardContent className="p-4">
                          <div className="flex items-center justify-between gap-3">
                            <div className="flex items-center gap-4 min-w-0">
                              <div className="w-10 h-10 rounded-full bg-muted flex items-center justify-center text-muted-foreground font-bold shrink-0">
                                {member.user?.name?.charAt(0) || 'U'}
                              </div>
                              <div className="min-w-0">
                                <p className="font-semibold text-foreground truncate">
                                  {member.user?.name || 'Unknown'}
                                </p>
                                <p className="text-sm text-muted-foreground truncate">{member.user?.email}</p>
                              </div>
                            </div>
                            <Badge variant="outline">Inactive</Badge>
                          </div>
                        </CardContent>
                      </Card>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </TabsContent>

        {/* Invitations Tab */}
        <TabsContent value="invitations">
          {isAdmin ? (
            <InvitationManagement daoId={daoId as string} isAdmin={isAdmin} />
          ) : (
            <Card>
              <CardContent className="p-8 text-center text-muted-foreground">
                Only community admins can manage invitations.
              </CardContent>
            </Card>
          )}
        </TabsContent>
      </Tabs>

      {/* Error Message */}
      {error && (
        <ErrorState title="Member action failed" message={error} />
      )}

      <ConfirmDialog
        open={Boolean(memberToRemove)}
        onClose={() => setMemberToRemove(null)}
        title="Remove member"
        description={`Are you sure you want to remove ${memberToRemove?.user?.name || 'this member'} from the community?`}
        confirmLabel="Remove"
        cancelLabel="Cancel"
        onConfirm={() => void handleRemoveMember()}
      />
    </div>
  );
}
