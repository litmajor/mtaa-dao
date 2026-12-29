import React from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { WorkspaceHeader } from '@/components/layouts/WorkspaceHeader';
import { ErrorState, GatedState } from '@/components/ui/fintech-states';

export default function DaoCheckoutPage() {
  const { id: daoId } = useParams<{ id: string }>();
  const navigate = useNavigate();

  if (!daoId) {
    return (
      <div className="mx-auto max-w-4xl p-6">
        <ErrorState title="Invalid community" message="No community ID was provided." />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6 px-4 py-6 sm:px-6">
      <WorkspaceHeader
        environment="okedi"
        title="Community Checkout"
        description="Manage community billing and subscription payments."
      />
      <GatedState
        title="Billing is handled in Community Subscription"
        message="Use Community Subscription to upgrade plans, review billing history, and settle community invoices."
        actionLabel="Open Community Subscription"
        onAction={() => navigate(`/dao/${daoId}/subscription`)}
      />
    </div>
  );
}
