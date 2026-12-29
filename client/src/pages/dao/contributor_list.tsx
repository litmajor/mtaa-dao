import { DaoTreasuryOverview } from "@/components/dao_treasury_overview";
import { VaultDisbursementAlert } from "@/components/vault_disbursement_alert";
import { CommunityVaultAnalyticsDashboard } from "@/components/community_vault_analytics_dashboard";
import { ContributorList } from "@/components/contributor_list";
import { WorkspaceHeader } from "@/components/layouts/WorkspaceHeader";

export default function DaoHomePage() {
  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-6 space-y-6">
      <WorkspaceHeader
        environment="okedi"
        title="Community Contributors & Vaults"
        description="Review contributor participation, shared vault analytics and disbursement alerts."
      />

      <DaoTreasuryOverview />

      <VaultDisbursementAlert vaultId="root-vault" showCommunityView />

      <CommunityVaultAnalyticsDashboard vaultId="community-vault" />

      <ContributorList />
    </div>
  );
}
