import React, { useState, useEffect } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { authClient } from '@/utils/authClient';
import { useAuth } from '@/contexts/auth-context';
import { useDaoContext } from '@/contexts/dao-context';
import RuleCard from '@/components/rules/RuleCard';
import RuleBuilder from '@/components/rules/RuleBuilder';
import TemplatesGallery from '@/components/rules/TemplatesGallery';
import { WorkspaceHeader } from '@/components/layouts/WorkspaceHeader';
import { Button } from '@/components/ui/button';
import { EmptyState, ErrorState, LoadingState, UnauthorizedState } from '@/components/ui/fintech-states';

export default function RulesDashboard() {
  const { id: daoId } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { identityTransition: { userId, isTransitionSettled } } = useAuth();
  const { daos, membershipState } = useDaoContext();
  const isAuthorizedDao =
    Boolean(daoId) &&
    membershipState.status === 'ready' &&
    daos.some((d) => d.id === daoId);
  const [rules, setRules] = useState<any[]>([]);
  const [showBuilder, setShowBuilder] = useState(false);
  const [showTemplates, setShowTemplates] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    if (daoId && isTransitionSettled && userId && isAuthorizedDao) {
      loadRules();
    } else {
      setLoading(!isTransitionSettled || membershipState.status === 'loading');
    }
  }, [daoId, isAuthorizedDao, isTransitionSettled, membershipState.status, userId]);

  const loadRules = async () => {
    if (!daoId) return;

    setLoading(true);
    setError('');
    try {
      const data = await authClient.get(`/api/v1/daos/${encodeURIComponent(daoId)}/rules`);
      setRules(data.data || data.rules || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load rules');
      console.error('Error loading rules:', err);
    } finally {
      setLoading(false);
    }
  };

  const handleRuleCreated = () => {
    loadRules();
    setShowBuilder(false);
    setShowTemplates(true);
  };

  if (!daoId) {
    return (
      <div className="mx-auto max-w-6xl p-6">
        <ErrorState title="Invalid community" message="No community ID was provided." />
      </div>
    );
  }

  if (!isTransitionSettled || membershipState.status === 'loading') {
    return (
      <div className="mx-auto max-w-6xl p-6">
        <LoadingState label="Loading community rules..." />
      </div>
    );
  }

  if (!isAuthorizedDao) {
    return (
      <div className="mx-auto max-w-6xl p-6 space-y-4">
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
    <div className="mx-auto max-w-6xl space-y-6 px-4 py-6 sm:px-6">
      <WorkspaceHeader
        environment="okedi"
        title="Community rules"
        description="Configure automated governance and financial rules for how your community operates."
        actions={
          <div className="flex flex-wrap gap-2">
            <Button
              onClick={() => {
                setShowBuilder(true);
                setShowTemplates(false);
              }}
              className="gap-2"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Create Custom Rule
            </Button>
            <Button
              variant="outline"
              onClick={() => setShowTemplates(!showTemplates)}
            >
              {showTemplates ? 'Hide' : 'Show'} Templates
            </Button>
          </div>
        }
      />

      {error && (
        <ErrorState
          title="Failed to load rules"
          message={error}
          onRetry={() => void loadRules()}
        />
      )}

      {/* Templates Gallery */}
      {showTemplates && (
        <div>
          <TemplatesGallery
            daoId={daoId}
            onSelect={() => {
              setShowBuilder(true);
              setShowTemplates(false);
            }}
          />
        </div>
      )}

      {/* Rule Builder */}
      {showBuilder && (
        <div>
          <RuleBuilder
            daoId={daoId}
            onCreated={handleRuleCreated}
            onCancel={() => {
              setShowBuilder(false);
              setShowTemplates(true);
            }}
          />
        </div>
      )}

      {/* Existing Rules */}
      <div className="space-y-4">
        <h2 className="text-xl font-semibold text-foreground">Your Rules</h2>

        {loading ? (
          <div className="py-8">
            <LoadingState label="Loading rules..." />
          </div>
        ) : rules.length === 0 ? (
          <EmptyState
            title="No rules created yet"
            description="Start with a template above or create a custom rule for your community."
            actionLabel="Create your first rule"
            onAction={() => {
              setShowBuilder(true);
              setShowTemplates(false);
            }}
          />
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {rules.map((rule: any) => (
              <RuleCard
                key={rule.id}
                rule={rule}
                daoId={daoId}
                onRefresh={loadRules}
              />
            ))}
          </div>
        )}
      </div>

      {/* Stats */}
      {rules.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="bg-card border border-border rounded-xl shadow-sm p-5">
            <div className="text-muted-foreground text-sm font-medium">Total Rules</div>
            <div className="text-3xl font-bold text-foreground mt-2">{rules.length}</div>
          </div>
          <div className="bg-card border border-border rounded-xl shadow-sm p-5">
            <div className="text-muted-foreground text-sm font-medium">Enabled Rules</div>
            <div className="text-3xl font-bold text-success mt-2">
              {rules.filter((r: any) => r.enabled).length}
            </div>
          </div>
          <div className="bg-card border border-border rounded-xl shadow-sm p-5">
            <div className="text-muted-foreground text-sm font-medium">Disabled Rules</div>
            <div className="text-3xl font-bold text-muted-foreground mt-2">
              {rules.filter((r: any) => !r.enabled).length}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
