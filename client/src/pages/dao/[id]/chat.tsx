import React from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '@/contexts/auth-context';
import { useDaoContext } from '@/contexts/dao-context';
import DaoChat from '@/components/dao-chat';
import { WorkspaceHeader } from '@/components/layouts/WorkspaceHeader';
import { ErrorState, LoadingState, UnauthorizedState } from '@/components/ui/fintech-states';
import { Button } from '@/components/ui/button';

export default function DaoChatPage() {
  const { id: daoId } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { user, identityTransition: { isTransitionSettled } } = useAuth();
  const { daos, membershipState } = useDaoContext();
  const authorizedDao =
    daoId && membershipState.status === 'ready'
      ? daos.find((d) => d.id === daoId) ?? null
      : null;

  if (!daoId) {
    return (
      <div className="mx-auto max-w-4xl p-6">
        <ErrorState title="Invalid community" message="No community ID was provided." />
      </div>
    );
  }

  if (!user) {
    return (
      <div className="mx-auto max-w-4xl p-6">
        <UnauthorizedState title="Sign in required" message="Please log in to access community chat." />
      </div>
    );
  }

  if (!isTransitionSettled || membershipState.status === 'loading') {
    return (
      <div className="mx-auto max-w-4xl p-6">
        <LoadingState label="Loading community chat..." />
      </div>
    );
  }

  if (!authorizedDao) {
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

  return (
    <div className="mx-auto max-w-6xl space-y-6 px-4 py-6 sm:px-6 h-full flex flex-col">
      <WorkspaceHeader
        environment="okedi"
        title={`${authorizedDao.name} chat`}
        description="Community announcements, member discussions and coordination."
      />
      <DaoChat 
        daoId={daoId} 
        daoName={authorizedDao.name}
        currentUserId={user.id}
      />
    </div>
  );
}
