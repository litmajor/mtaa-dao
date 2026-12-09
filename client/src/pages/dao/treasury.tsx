// pages/dao/treasury.tsx

import { useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { DaoTreasuryOverview } from "@/components/dao_treasury_overview";
import UnifiedMultisigTreasuryFlow from "@/components/treasury/UnifiedMultisigFlow";
import WithdrawalSettlementsPanel from "@/components/treasury/WithdrawalSettlementsPanel";
import TimelockGovernancePanel from "@/components/treasury/TimelockGovernancePanel";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

type TreasuryTab = "overview" | "settlements" | "multisig";

function resolveTabFromHash(hash: string): TreasuryTab {
  if (hash === "#settlements") return "settlements";
  if (hash === "#multisig" || hash === "#timelocks") return "multisig";
  return "overview";
}

export default function TreasuryPage({ daoId }: { daoId?: string }) {
  const location = useLocation();
  const [activeTab, setActiveTab] = useState<TreasuryTab>(() =>
    resolveTabFromHash(location.hash)
  );
  const [multisigRefreshKey, setMultisigRefreshKey] = useState(0);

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
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-bold text-foreground">DAO Treasury</h1>
        <p className="text-sm text-muted-foreground">
          Monitor balances, track approved payout settlements, sign multisig proposals, and govern transfer timelocks.
        </p>
      </div>

      {daoId ? (
        <Tabs
          value={activeTab}
          onValueChange={(v) => setActiveTab(v as TreasuryTab)}
          className="space-y-6"
        >
          <TabsList className="flex flex-wrap h-auto gap-1">
            <TabsTrigger value="overview">Overview &amp; Rotation</TabsTrigger>
            <TabsTrigger value="settlements">Withdrawal Settlements</TabsTrigger>
            <TabsTrigger value="multisig">Multisig &amp; Timelocks</TabsTrigger>
          </TabsList>

          <TabsContent value="overview" className="space-y-6">
            <DaoTreasuryOverview daoId={daoId} />
          </TabsContent>

          <TabsContent value="settlements" className="space-y-6">
            <WithdrawalSettlementsPanel
              daoId={daoId}
              onJumpToMultisig={() => setActiveTab("multisig")}
              onSettlementChanged={() => setMultisigRefreshKey((k) => k + 1)}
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
        </Tabs>
      ) : (
        <DaoTreasuryOverview daoId={daoId} />
      )}
    </div>
  );
}

