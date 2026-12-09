// pages/dao/treasury.tsx

import { DaoTreasuryOverview } from "@/components/dao_treasury_overview"
import UnifiedMultisigTreasuryFlow from "@/components/treasury/UnifiedMultisigFlow"

export default function TreasuryPage({ daoId }: { daoId?: string }) {
  return (
    <div className="max-w-5xl mx-auto px-4 py-10 space-y-8">
      <h1 className="text-2xl font-bold text-foreground">DAO Treasury</h1>
      <DaoTreasuryOverview daoId={daoId} />
      {daoId && (
        <section id="multisig" aria-label="On-Chain Treasury Multisig">
          <UnifiedMultisigTreasuryFlow daoId={daoId} />
        </section>
      )}
    </div>
  );
}

