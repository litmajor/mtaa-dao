// pages/dao/treasury.tsx

import { useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { DaoTreasuryOverview } from "@/components/dao_treasury_overview";
import UnifiedMultisigTreasuryFlow from "@/components/treasury/UnifiedMultisigFlow";
import WithdrawalSettlementsPanel from "@/components/treasury/WithdrawalSettlementsPanel";
import TimelockGovernancePanel from "@/components/treasury/TimelockGovernancePanel";
import GoLivePanel from "@/components/treasury/GoLivePanel";
import SignerManagementPanel from "@/components/treasury/SignerManagementPanel";
import PayoutConfirmationPanel, { PayoutConfirmationBanner } from "@/components/treasury/PayoutConfirmationPanel";
import ContributionsWorkspace from "@/components/dashboard/ContributionsWorkspace";
import DisbursementWorkspace from "@/components/treasury/DisbursementWorkspace";
import LoanWorkspace from "@/components/treasury/LoanWorkspace";
import { DaoInvestmentVaultsPanel } from "@/components/treasury/DaoInvestmentVaultsPanel";
import { useDaoContext } from "@/contexts/dao-context";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { WorkspaceHeader } from "@/components/layouts/WorkspaceHeader";
import { Link } from "react-router-dom";

type TreasuryTab = "overview" | "investments" | "contributions" | "disbursements" | "loans" | "settlements" | "multisig" | "golive" | "signers";

function resolveTabFromHash(hash: string): TreasuryTab {
  if (hash === "#investments") return "investments";
  if (hash === "#settlements") return "settlements";
  if (hash === "#contributions") return "contributions";
  if (hash === "#disbursements") return "disbursements";
  if (hash === "#loans") return "loans";
  if (hash === "#multisig" || hash === "#timelocks") return "multisig";
  if (hash === "#golive") return "golive";
  if (hash === "#signers") return "signers";
  return "overview";
}

export default function TreasuryPage({ daoId }: { daoId?: string }) {
  const location = useLocation();
  const { selectedDao } = useDaoContext();
  const canManageInvestments =
    selectedDao?.id === daoId && (selectedDao?.role === "admin" || selectedDao?.role === "elder");
  const [activeTab, setActiveTab] = useState<TreasuryTab>(() =>
    resolveTabFromHash(location.hash)
  );
  const [multisigRefreshKey, setMultisigRefreshKey] = useState(0);
  const refreshAll = () => setMultisigRefreshKey((k) => k + 1);

  useEffect(() => {
    const targetTab = resolveTabFromHash(location.hash);
    setActiveTab(targetTab);
    if (location.hash === "#timelocks") {
      setTimeout(() => {
        document.getElementById("timelocks")?.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 150);
    }
  }, [location.hash]);

  return (
    <div className="max-w-5xl mx-auto px-4 py-10 space-y-6">
      {daoId ? (
        <WorkspaceHeader
          environment="okedi"
          title="Community Treasury"
          description="Review shared funds, approved settlements, financial records and treasury security."
        />
      ) : (
        <div className="rounded-xl border border-border bg-card p-6">
          <h1 className="text-xl font-semibold">Choose a community</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Treasury information is scoped to a community. Choose a community before opening treasury.
          </p>
          <Link to="/daos" className="mt-4 inline-flex min-h-11 items-center rounded-md border border-border px-4 text-sm font-medium">
            Browse communities
          </Link>
        </div>
      )}

      {daoId && (
        <PayoutConfirmationBanner
          key={`banner-${multisigRefreshKey}`}
          daoId={daoId}
          onOpen={() => setActiveTab("settlements")}
        />
      )}

      {daoId ? (
        <Tabs
          value={activeTab}
          onValueChange={(v) => setActiveTab(v as TreasuryTab)}
          className="space-y-6"
        >
          <TabsList className="flex flex-wrap h-auto gap-1">
            <TabsTrigger value="overview">Overview &amp; Rotation</TabsTrigger>
            <TabsTrigger value="investments">Investment Vaults</TabsTrigger>
            <TabsTrigger value="contributions">Contributions</TabsTrigger>
            <TabsTrigger value="disbursements">Disbursements</TabsTrigger>
            <TabsTrigger value="loans">Chama Loans</TabsTrigger>
            <TabsTrigger value="settlements">Withdrawal Settlements</TabsTrigger>
            <TabsTrigger value="multisig">Multisig &amp; Timelocks</TabsTrigger>
            <TabsTrigger value="golive">Go Live</TabsTrigger>
            <TabsTrigger value="signers">Signers</TabsTrigger>
          </TabsList>

          <TabsContent value="overview" className="space-y-6">
            <DaoTreasuryOverview daoId={daoId} />
          </TabsContent>

          <TabsContent value="investments" className="space-y-6">
            <DaoInvestmentVaultsPanel
              daoId={daoId}
              canManage={canManageInvestments}
              onJumpToTreasury={() => setActiveTab("overview")}
            />
          </TabsContent>

          <TabsContent value="contributions" className="space-y-6">
            <ContributionsWorkspace daoId={daoId} />
          </TabsContent>

          <TabsContent value="disbursements" className="space-y-6">
            <DisbursementWorkspace daoId={daoId} />
          </TabsContent>

          <TabsContent value="loans" className="space-y-6">
            <LoanWorkspace daoId={daoId} />
          </TabsContent>

          <TabsContent value="settlements" className="space-y-6">
            <WithdrawalSettlementsPanel
              daoId={daoId}
              onJumpToMultisig={() => setActiveTab("multisig")}
              onSettlementChanged={refreshAll}
            />
            <PayoutConfirmationPanel
              key={`payouts-${multisigRefreshKey}`}
              daoId={daoId}
              onChanged={refreshAll}
            />
          </TabsContent>

          <TabsContent value="multisig" className="space-y-6">
            <section id="multisig" aria-label="On-Chain Treasury Multisig">
              <UnifiedMultisigTreasuryFlow
                key={`${daoId}-${multisigRefreshKey}`}
                daoId={daoId}
              />
            </section>
            <TimelockGovernancePanel
              daoId={daoId}
              onProposalSubmitted={() => setMultisigRefreshKey((k) => k + 1)}
            />
          </TabsContent>

          <TabsContent value="golive" className="space-y-6">
            <GoLivePanel daoId={daoId} onChanged={refreshAll} />
          </TabsContent>

          <TabsContent value="signers" className="space-y-6">
            <SignerManagementPanel daoId={daoId} onChanged={refreshAll} />
          </TabsContent>
        </Tabs>
      ) : null}
    </div>
  );
}

