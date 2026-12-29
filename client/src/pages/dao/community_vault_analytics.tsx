
import { CommunityVaultAnalyticsDashboard } from "@/components/community_vault_analytics_dashboard";
import { WorkspaceHeader } from "@/components/layouts/WorkspaceHeader";

export default function CommunityVaultPage() {
  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-6 space-y-6">
      <WorkspaceHeader
        environment="okedi"
        title="Community Vault Analytics"
        description="Inspect shared community vault performance, allocations and inflows."
      />
      <CommunityVaultAnalyticsDashboard vaultId="community-vault" />
    </div>
  );
}