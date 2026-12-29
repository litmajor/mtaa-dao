import React, { useState, useEffect } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { authClient } from '@/utils/authClient';
import { CheckCircle, XCircle, AlertCircle, Lock } from 'lucide-react';
import ConfirmDialog from '@/components/ConfirmDialog';
import { ErrorState, LoadingState } from '@/components/ui/fintech-states';

interface InviteDetails {
  id: string;
  daoId: string;
  role: string;
  status: 'pending' | 'accepted' | 'rejected' | 'expired';
  expiresAt?: string;
  dao?: {
    id: string;
    name: string;
    description?: string;
    daoType: string;
    memberCount: number;
    treasury: number;
    creatorName: string;
  };
  invitedBy?: {
    name: string;
    avatar?: string;
  };
}

export default function InviteAcceptancePage() {
  const navigate = useNavigate();
  const { token } = useParams<{ token: string }>();
  const [inviteDetails, setInviteDetails] = useState<InviteDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [processing, setProcessing] = useState(false);
  const [completed, setCompleted] = useState<'accepted' | 'rejected' | null>(null);
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [rejectConfirmOpen, setRejectConfirmOpen] = useState(false);

  useEffect(() => {
    // User is logged in if token exists, let authClient handle it
    if (token) {
      fetchInviteDetails();
    }
  }, [token]);

  const fetchInviteDetails = async () => {
    try {
      setLoading(true);
      const data = await authClient.get(`/api/invitations/${token}/details`);
      setInviteDetails(data);
      setError(null);
      try {
        await authClient.get('/api/auth/user');
        setIsLoggedIn(true);
      } catch {
        setIsLoggedIn(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load invitation details');
    } finally {
      setLoading(false);
    }
  };

  const handleAcceptInvite = async () => {
    if (!isLoggedIn) {
      // Redirect to login with return URL
      navigate(`/login?redirectTo=${encodeURIComponent(window.location.pathname)}`);
      return;
    }

    try {
      setProcessing(true);
      await authClient.post(`/api/invitations/${token}/accept`, {});

      setCompleted('accepted');
      setTimeout(() => {
        navigate(`/dao/${inviteDetails?.daoId}`);
      }, 2000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to accept invitation');
    } finally {
      setProcessing(false);
    }
  };

  const handleRejectInvite = async () => {
    setRejectConfirmOpen(false);
    try {
      setProcessing(true);
      await authClient.post(`/api/invitations/${token}/reject`, {});

      setCompleted('rejected');
      setTimeout(() => {
        navigate('/');
      }, 2000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reject invitation');
    } finally {
      setProcessing(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-background text-foreground flex items-center justify-center p-4">
        <Card className="w-full max-w-md">
          <CardContent className="p-8 flex flex-col items-center justify-center gap-4">
            <LoadingState label="Loading invitation details..." />
          </CardContent>
        </Card>
      </div>
    );
  }

  if (error && !inviteDetails) {
    return (
      <div className="min-h-screen bg-background text-foreground flex items-center justify-center p-4">
        <div className="w-full max-w-md space-y-4">
          <ErrorState
            title="Invalid Invitation"
            message={error}
            onRetry={() => void fetchInviteDetails()}
          />
          <Button onClick={() => navigate('/')} variant="outline" className="w-full min-h-11">
            Go to Home
          </Button>
        </div>
      </div>
    );
  }

  if (completed === 'accepted') {
    return (
      <div className="min-h-screen bg-background text-foreground flex items-center justify-center p-4">
        <Card className="w-full max-w-md border-success/40">
          <CardContent className="p-8 text-center">
            <CheckCircle className="w-16 h-16 text-success mx-auto mb-4" aria-hidden="true" />
            <h1 className="text-2xl font-bold mb-2">Invitation Accepted!</h1>
            <p className="text-muted-foreground mb-6">
              You have successfully joined {inviteDetails?.dao?.name}
            </p>
            <p className="text-sm text-muted-foreground">
              Redirecting to community page...
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (completed === 'rejected') {
    return (
      <div className="min-h-screen bg-background text-foreground flex items-center justify-center p-4">
        <Card className="w-full max-w-md">
          <CardContent className="p-8 text-center">
            <XCircle className="w-16 h-16 text-muted-foreground mx-auto mb-4" aria-hidden="true" />
            <h1 className="text-2xl font-bold mb-2">Invitation Declined</h1>
            <p className="text-muted-foreground mb-6">
              You have declined the invitation to {inviteDetails?.dao?.name}
            </p>
            <p className="text-sm text-muted-foreground">
              Redirecting to home page...
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }

  const isExpired =
    inviteDetails?.expiresAt &&
    new Date(inviteDetails.expiresAt) < new Date();

  const getRoleBadgeColor = (role: string) => {
    const colors: { [key: string]: string } = {
      elder: 'bg-blue-600',
      treasurer: 'bg-green-600',
      proposer: 'bg-orange-600',
      member: 'bg-gray-600'
    };
    return colors[role] || 'bg-gray-600';
  };

  return (
    <div className="min-h-screen bg-background text-foreground flex items-center justify-center p-4 py-8">
      <Card className="w-full max-w-2xl">
        <CardHeader className="bg-gradient-to-r from-teal-600 to-blue-600 text-white rounded-t-lg">
          <CardTitle className="text-2xl">Community Invitation</CardTitle>
        </CardHeader>

        <CardContent className="p-6 sm:p-8 space-y-6">
          {/* DAO Preview */}
          {inviteDetails?.dao && (
            <div className="space-y-4">
              <h2 className="text-xl font-semibold text-foreground">{inviteDetails.dao.name}</h2>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="p-3 bg-muted/60 rounded-lg">
                  <p className="text-xs text-muted-foreground mb-1">Community Type</p>
                  <p className="font-semibold capitalize text-foreground">
                    {inviteDetails.dao.daoType}
                  </p>
                </div>
                <div className="p-3 bg-muted/60 rounded-lg">
                  <p className="text-xs text-muted-foreground mb-1">Your Role</p>
                  <Badge
                    className={`${getRoleBadgeColor(inviteDetails.role)} text-white`}
                  >
                    {inviteDetails.role}
                  </Badge>
                </div>
                <div className="p-3 bg-muted/60 rounded-lg">
                  <p className="text-xs text-muted-foreground mb-1">Members</p>
                  <p className="font-semibold text-foreground">{inviteDetails.dao.memberCount ?? 'Unavailable'}</p>
                </div>
                <div className="p-3 bg-muted/60 rounded-lg">
                  <p className="text-xs text-muted-foreground mb-1">Treasury</p>
                  <p className="font-semibold text-foreground">
                    {inviteDetails.dao.treasury == null
                      ? 'Unavailable'
                      : `$${Number(inviteDetails.dao.treasury).toLocaleString()}`}
                  </p>
                </div>
              </div>

              {inviteDetails.dao.description && (
                <div>
                  <p className="text-sm text-muted-foreground mb-2">About this community:</p>
                  <p className="text-foreground">{inviteDetails.dao.description}</p>
                </div>
              )}

              {inviteDetails.invitedBy && (
                <div className="p-4 bg-info/10 rounded-lg border border-info/30">
                  <p className="text-sm text-muted-foreground mb-2">Invited by:</p>
                  <div className="flex items-center gap-2">
                    {inviteDetails.invitedBy.avatar ? (
                      <img
                        src={inviteDetails.invitedBy.avatar}
                        alt={inviteDetails.invitedBy.name}
                        className="w-8 h-8 rounded-full"
                      />
                    ) : (
                      <div className="w-8 h-8 rounded-full bg-gradient-to-br from-teal-400 to-teal-600 flex items-center justify-center text-white text-sm font-bold">
                        {inviteDetails.invitedBy.name?.charAt(0) || 'U'}
                      </div>
                    )}
                    <span className="font-semibold text-foreground">{inviteDetails.invitedBy.name}</span>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Expiry Warning */}
          {isExpired && (
            <div role="alert" className="p-4 bg-danger/10 rounded-lg border border-danger/30 flex items-start gap-3">
              <AlertCircle className="w-5 h-5 text-danger mt-0.5 flex-shrink-0" aria-hidden="true" />
              <div>
                <p className="font-semibold text-danger">Invitation Expired</p>
                <p className="text-sm text-muted-foreground">
                  This invitation expired on{' '}
                  {new Date(inviteDetails?.expiresAt || '').toLocaleDateString()}
                </p>
              </div>
            </div>
          )}

          {/* Expiry Info */}
          {inviteDetails?.expiresAt && !isExpired && (
            <div className="p-3 bg-warning/10 border border-warning/30 rounded text-sm text-warning">
              This invitation expires on{' '}
              {new Date(inviteDetails.expiresAt).toLocaleDateString()}
            </div>
          )}

          {/* Error Message */}
          {error && (
            <div role="alert" className="p-4 bg-danger/10 rounded-lg border border-danger/30">
              <p className="text-danger text-sm">{error}</p>
            </div>
          )}

          {/* Actions */}
          <div className="flex flex-col sm:flex-row gap-3 pt-4">
            {!isExpired && inviteDetails?.status === 'pending' ? (
              <>
                {!isLoggedIn ? (
                  <Button
                    onClick={handleAcceptInvite}
                    className="flex-1 gap-2 min-h-11"
                    disabled={processing}
                  >
                    <Lock className="w-4 h-4" aria-hidden="true" />
                    Sign in to Accept
                  </Button>
                ) : (
                  <>
                    <Button
                      onClick={handleAcceptInvite}
                      className="flex-1 gap-2 min-h-11 bg-emerald-600 hover:bg-emerald-700 text-white"
                      disabled={processing}
                    >
                      <CheckCircle className="w-4 h-4" aria-hidden="true" />
                      {processing ? 'Accepting...' : 'Accept Invitation'}
                    </Button>
                    <Button
                      onClick={() => setRejectConfirmOpen(true)}
                      variant="outline"
                      className="flex-1 gap-2 min-h-11"
                      disabled={processing}
                    >
                      <XCircle className="w-4 h-4" aria-hidden="true" />
                      Decline
                    </Button>
                  </>
                )}
              </>
            ) : (
              <Button onClick={() => navigate('/')} className="w-full min-h-11">
                Go to Home
              </Button>
            )}
          </div>
        </CardContent>
      </Card>
      <ConfirmDialog
        open={rejectConfirmOpen}
        onClose={() => setRejectConfirmOpen(false)}
        title="Decline Invitation"
        description="Are you sure you want to decline this community invitation?"
        confirmLabel="Decline"
        cancelLabel="Cancel"
        onConfirm={handleRejectInvite}
      />
    </div>
  );
}
