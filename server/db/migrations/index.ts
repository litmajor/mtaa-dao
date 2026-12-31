/**
 * Migration Runner
 * Execute all database migrations to set up the database
 */

import { pool } from '../../db';
import { migrateCEXTables, rollbackCEXTables } from './004-cex-tables';
import { migrateFuturesInfrastructure, rollbackFuturesInfrastructure } from './005-futures-infrastructure';
import { migrateNotificationTables } from './001-notification-system';
import { migrateRulesEngine } from './002-rules-engine';
import { migrateLimitOrdersTables } from './003-limit-orders';
import { migrateCrossChainTables, rollbackCrossChainTables } from './007-cross-chain-support';
import { migrateAgentSubscriptions, rollbackAgentSubscriptions } from './018-agent-subscriptions-indexer';
import { migrateRecoveryWorkflows, rollbackRecoveryWorkflows } from './019-recovery-workflows';
import { migrateStrategyTables, rollbackStrategyTables } from './022-strategy-schema';
import { migrateIdempotencyKeysTable, rollbackIdempotencyKeysTable } from './020-idempotency-keys';
import { migratePaymentSystemTables, rollbackPaymentSystemTables } from './021-payment-system-tables';
import { migrateBlockchainTransactions, rollbackBlockchainTransactions } from './021-blockchain-transactions';
import { migrateYukiWatchlists, rollbackYukiWatchlists } from './023-yuki-watchlists';
import { migrateRewardRequestsTable, rollbackRewardRequestsTable } from './024-reward-requests';
import { migrateDomainEventsTable, rollbackDomainEventsTable } from './025-domain-events';
import { migrateProcessedEventsTable, rollbackProcessedEventsTable } from './026-processed-events';
import { migrateEventDeadLettersTable, rollbackEventDeadLettersTable } from './027-event-dead-letters';
import { migrateCommandLogTable, rollbackCommandLogTable } from './028-command-log';
import { migratePaymentDomainTables, rollbackPaymentDomainTables } from './029-payment-domain';
import { migrateVaultDomainTables, rollbackVaultDomainTables } from './030-vault-domain';
import { migrateTreasuryDomainTables, rollbackTreasuryDomainTables } from './031-treasury-domain';
import { migrateInvestmentPoolsTables, rollbackInvestmentPoolsTables } from './032-investment-pools';
import { migrateMonitoringMetricsTables, rollbackMonitoringMetricsTables } from './033-monitoring-metrics';
import { migrateTokenomicsTables, rollbackTokenomicsTables } from './034-tokenomics';
import { migrateTreasuryEventCursors, rollbackTreasuryEventCursors } from './035-treasury-event-cursors';
import { migrateWalletSessionIndexes, rollbackWalletSessionIndexes } from './036-wallet-session-indexes';
import {
  migratePaymentIdempotencyConstraints,
  rollbackPaymentIdempotencyConstraints,
} from './037-payment-idempotency-constraints';
import { migrateAuditLogConsolidation, rollbackAuditLogConsolidation } from './038-audit-log-consolidation';
import { migrateValuationAssets, rollbackValuationAssets } from './039-valuation-assets';
import {
  migrateTop100ValuationAssets,
  rollbackTop100ValuationAssets,
} from './040-valuation-assets-top-100';
import {
  migrateValuationAssetCandidates,
  rollbackValuationAssetCandidates,
} from './041-valuation-asset-candidates';
import {
  migrateExchangeFeeScheduleHistory,
  rollbackExchangeFeeScheduleHistory,
} from './042-exchange-fee-schedule-history';
import {
  migrateServiceAccountAccountingConstraints,
  rollbackServiceAccountAccountingConstraints,
} from './043-service-account-accounting-constraints';
import {
  migrateContributionGraphProofUniqueness,
  rollbackContributionGraphProofUniqueness,
} from './044-contribution-graph-proof-uniqueness';
import {
  migrateNavOracleState,
  rollbackNavOracleState,
} from './045-nav-oracle-state';
import {
  migratePoolShareIdempotency,
  rollbackPoolShareIdempotency,
} from './046-pool-share-idempotency';
import {
  migratePoolShareMarketplace,
  rollbackPoolShareMarketplace,
} from './047-pool-share-marketplace';
import {
  migrateWalletRegistrationHardening,
  rollbackWalletRegistrationHardening,
} from './048-wallet-registration-hardening';
import {
  migrateRotationContributionAmount,
  rollbackRotationContributionAmount,
} from './049-rotation-contribution-amount';
import { migrateSelfCustodyRamps } from './050-self-custody-ramps';
import { migrateAuthSessionStore, rollbackAuthSessionStore } from './051-auth-session-store';
import {
  migrateSelfCustodyRampWebhookInbox,
  rollbackSelfCustodyRampWebhookInbox,
} from './052-self-custody-ramp-webhook-inbox';
import { migrateProxyReconciliationAudits } from './053-mark-proxy-reconciliations-unverified';
import { migrateChainIdentityToHoldings } from './054-add-chain-identity-to-holdings';
import { migrateUnifiedPlatformLedger } from './055-unified-platform-ledger';
import { migrateAccountTransactionReferenceScope } from './057-account-transaction-reference-scope';
import { migrateCeloStablecoinValuationCoverage } from './058-celo-stablecoin-valuation-coverage';
import { migrateFinancialOperations } from './059-financial-operations';
import { migrateProviderSettlementIdentifiers } from './060-provider-settlement-identifiers';
import { migrateDaoContributionSettlementEvidence } from './061-dao-contribution-settlement-evidence';
import { migrateProposalExecutionSafety } from './062-proposal-execution-safety';
import { migrateReconciliationPrecision } from './056-increase-reconciliation-precision';
import {
  migrateTransactionalOutboxLeases,
  rollbackTransactionalOutboxLeases,
} from './063-transactional-outbox-leases';
import {
  migrateFinancialReconciliationRegistry,
  rollbackFinancialReconciliationRegistry,
} from './064-financial-reconciliation-registry';
import { migrateP2pTransfers } from './065-p2p-transfers';
import { migrateDaoTreasuryControls } from './066-dao-treasury-controls';
import { migrateWalletCanonicalModel } from './067-wallet-canonical-model';
import { migrateTreasuryDeploymentJobs } from './068-treasury-deployment-jobs';
import { migrateTreasuryOnchainActions } from './069-treasury-onchain-actions';
import { migrateWalletVerificationAndFounderAdmin } from './069-wallet-verification-and-founder-admin';
import { migrateTreasuryWithdrawals } from './070-treasury-withdrawals';
import { migrateTreasuryActivations } from './071-treasury-activations';
import { migrateTreasurySignerChanges } from './072-treasury-signer-changes';
import { migratePayoutConfirmation } from './073-payout-confirmation';
import { migrateRotationLive } from './075-rotation-live';
import { migratePayoutAnomalies } from './074-payout-anomalies';
import { migrateVoteIntegrity } from './076-vote-integrity';
import { migrateDaoCreationIntegrity } from './078-dao-creation-and-contribution-integrity';
import { migrateContributionIdempotency } from './079-contribution-idempotency';
import { migrateDaoSpawnIdempotency } from './080-dao-spawn-idempotency';
import { migrateRetireLegacyKeyTables } from './081-retire-legacy-key-tables';
import { migrateEnsureReferralsTable } from './082-ensure-referrals-table';
import { migrateVaultTransactionEventIndexing } from './083-vault-transaction-event-indexing';
import { migrateFinancialPriceProvenance } from './084-financial-price-provenance';

// Bump this when adding or changing migrations in this runner.
const CURRENT_MIGRATION_REVISION = '084';

export interface MigrationResult {
  success: boolean;
  timestamp: Date;
  duration: number; // milliseconds
  errors?: string[];
}

/**
 * Run all migrations in order
 */
export async function runAllMigrations(): Promise<MigrationResult> {
  const startTime = Date.now();
  const errors: string[] = [];

  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migration_state (
        id SMALLINT PRIMARY KEY CHECK (id = 1),
        revision TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    const state = await pool.query<{ revision: string }>(
      'SELECT revision FROM public.schema_migration_state WHERE id = 1'
    );
    if (
      state.rows[0]?.revision === CURRENT_MIGRATION_REVISION &&
      process.env.FORCE_MIGRATIONS !== 'true'
    ) {
      const duration = Date.now() - startTime;
      console.log(`[MIGRATIONS] Schema is current at revision ${CURRENT_MIGRATION_REVISION}; skipping`);
      return { success: true, timestamp: new Date(), duration };
    }

    console.log('🚀 Starting migration sequence...\n');

    // Run in order to respect dependencies
    try {
      await migrateNotificationTables();
    } catch (err: any) {
      errors.push(`Notification migration failed: ${err.message}`);
    }

    try {
      await migrateRulesEngine();
    } catch (err: any) {
      errors.push(`Rules engine migration failed: ${err.message}`);
    }

    try {
      await migrateLimitOrdersTables();
    } catch (err: any) {
      errors.push(`Limit orders migration failed: ${err.message}`);
    }

    try {
      await migrateCEXTables();
    } catch (err: any) {
      errors.push(`CEX tables migration failed: ${err.message}`);
      throw err; // This is critical, stop here
    }

    try {
      await migrateFuturesInfrastructure();
    } catch (err: any) {
      errors.push(`Futures infrastructure migration failed: ${err.message}`);
      throw err; // Critical: depends on cex_credentials, stop here
    }

    try {
      await migrateCrossChainTables();
    } catch (err: any) {
      errors.push(`Cross-chain migration failed: ${err.message}`);
      // Non-critical, continue with other migrations
    }

    try {
      await migrateAgentSubscriptions();
    } catch (err: any) {
      errors.push(`Agent subscriptions migration failed: ${err.message}`);
    }

    try {
      await migrateStrategyTables();
    } catch (err: any) {
      errors.push(`Strategy schema migration failed: ${err.message}`);
    }


    try {
      await migrateRecoveryWorkflows();
    } catch (err: any) {
      errors.push(`Recovery workflows migration failed: ${err.message}`);
    }

    try {
      await migrateDomainEventsTable();
    } catch (err: any) {
      errors.push(`Domain events migration failed: ${err.message}`);
    }

    try {
      await migrateProcessedEventsTable();
    } catch (err: any) {
      errors.push(`Processed events migration failed: ${err.message}`);
    }

    try {
      await migrateEventDeadLettersTable();
    } catch (err: any) {
      errors.push(`Event dead letters migration failed: ${err.message}`);
    }

    try {
      await migrateCommandLogTable();
    } catch (err: any) {
      errors.push(`Command log migration failed: ${err.message}`);
    }

    try {
      await migrateIdempotencyKeysTable();
    } catch (err: any) {
      errors.push(`Idempotency keys table migration failed: ${err.message}`);
    }

    try {
      await migratePaymentDomainTables();
    } catch (err: any) {
      errors.push(`Payment domain migration failed: ${err.message}`);
      throw err; // Critical migration: do not continue with incomplete payment schema
    }

    try {
      await migratePaymentSystemTables();
    } catch (err: any) {
      errors.push(`Payment system tables migration failed: ${err.message}`);
      throw err; // Critical migration: do not continue with incomplete payment recovery/circuit breaker schema
    }

    try {
      await migrateBlockchainTransactions();
    } catch (err: any) {
      errors.push(`Blockchain transactions migration failed: ${err.message}`);
      throw err; // Critical migration: do not continue with incomplete blockchain transaction tracking schema
    }

    try {
      await migrateVaultDomainTables();
    } catch (err: any) {
      errors.push(`Vault domain migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateTreasuryDomainTables();
    } catch (err: any) {
      errors.push(`Treasury domain migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateInvestmentPoolsTables();
    } catch (err: any) {
      errors.push(`Investment pools migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateYukiWatchlists();
    } catch (err: any) {
      errors.push(`Yuki watchlists migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateRewardRequestsTable();
    } catch (err: any) {
      errors.push(`Reward requests migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateMonitoringMetricsTables();
    } catch (err: any) {
      errors.push(`Monitoring metrics migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateTokenomicsTables();
    } catch (err: any) {
      errors.push(`Tokenomics tables migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateTreasuryEventCursors();
    } catch (err: any) {
      errors.push(`Treasury event cursor migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateWalletSessionIndexes();
    } catch (err: any) {
      errors.push(`Wallet session indexes migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migratePaymentIdempotencyConstraints();
    } catch (err: any) {
      errors.push(`Payment idempotency constraints migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateAuditLogConsolidation();
    } catch (err: any) {
      errors.push(`Audit log consolidation migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateValuationAssets();
    } catch (err: any) {
      errors.push(`Valuation assets migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateTop100ValuationAssets();
    } catch (err: any) {
      errors.push(`Top-100 valuation assets migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateValuationAssetCandidates();
    } catch (err: any) {
      errors.push(`Valuation asset candidates migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateExchangeFeeScheduleHistory();
    } catch (err: any) {
      errors.push(`Exchange fee schedule history migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateServiceAccountAccountingConstraints();
    } catch (err: any) {
      errors.push(`Service account accounting constraints migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateContributionGraphProofUniqueness();
    } catch (err: any) {
      errors.push(`Contribution proof uniqueness migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateNavOracleState();
    } catch (err: any) {
      errors.push(`NAV oracle state migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migratePoolShareIdempotency();
    } catch (err: any) {
      errors.push(`Pool share idempotency migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migratePoolShareMarketplace();
    } catch (err: any) {
      errors.push(`Pool share marketplace migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateWalletRegistrationHardening();
    } catch (err: any) {
      errors.push(`Wallet registration hardening migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateRotationContributionAmount();
    } catch (err: any) {
      errors.push(`Rotation contribution amount migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateSelfCustodyRamps();
    } catch (err: any) {
      errors.push(`Self-custody ramp migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateAuthSessionStore();
    } catch (err: any) {
      errors.push(`Auth session store migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateSelfCustodyRampWebhookInbox();
    } catch (err: any) {
      errors.push(`Self-custody ramp webhook inbox migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateProxyReconciliationAudits();
    } catch (err: any) {
      errors.push(`Proxy reconciliation audit migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateChainIdentityToHoldings();
    } catch (err: any) {
      errors.push(`Chain identity migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateUnifiedPlatformLedger();
    } catch (err: any) {
      errors.push(`Unified platform ledger migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateReconciliationPrecision();
    } catch (err: any) {
      errors.push(`Reconciliation precision migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateAccountTransactionReferenceScope();
    } catch (err: any) {
      errors.push(`Account transaction reference scope migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateCeloStablecoinValuationCoverage();
    } catch (err: any) {
      errors.push(`Celo stablecoin valuation coverage migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateFinancialOperations();
      await migrateProviderSettlementIdentifiers();
      await migrateDaoContributionSettlementEvidence();
      await migrateProposalExecutionSafety();
    } catch (err: any) {
      errors.push(`Financial operation/provider settlement migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateTransactionalOutboxLeases();
    } catch (err: any) {
      errors.push(`Transactional outbox lease migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateFinancialReconciliationRegistry();
    } catch (err: any) {
      errors.push(`Financial reconciliation registry migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateP2pTransfers();
    } catch (err: any) {
      errors.push(`P2P transfers migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateDaoTreasuryControls();
    } catch (err: any) {
      errors.push(`DAO treasury controls migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateWalletCanonicalModel();
    } catch (err: any) {
      errors.push(`Wallet canonical model migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateTreasuryDeploymentJobs();
    } catch (err: any) {
      errors.push(`Treasury deployment jobs migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateTreasuryOnchainActions();
    } catch (err: any) {
      errors.push(`Treasury on-chain actions migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateWalletVerificationAndFounderAdmin();
    } catch (err: any) {
      errors.push(`Wallet verification and founder admin migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateTreasuryWithdrawals();
    } catch (err: any) {
      errors.push(`Treasury withdrawals migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateTreasuryActivations();
      await migrateTreasurySignerChanges();
      await migratePayoutConfirmation();
      await migrateRotationLive();
      await migratePayoutAnomalies();
    } catch (err: any) {
      errors.push(`Treasury activations migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateVoteIntegrity();
    } catch (err: any) {
      errors.push(`Vote integrity migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateDaoCreationIntegrity();
    } catch (err: any) {
      errors.push(`DAO creation eligibility migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateContributionIdempotency();
    } catch (err: any) {
      errors.push(`Contribution idempotency migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateDaoSpawnIdempotency();
    } catch (err: any) {
      errors.push(`DAO spawn idempotency migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateRetireLegacyKeyTables();
    } catch (err: any) {
      errors.push(`Retire legacy key tables migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateEnsureReferralsTable();
    } catch (err: any) {
      errors.push(`Ensure referrals table migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateVaultTransactionEventIndexing();
    } catch (err: any) {
      errors.push(`Vault transaction event indexing migration failed: ${err.message}`);
      throw err;
    }

    try {
      await migrateFinancialPriceProvenance();
    } catch (err: any) {
      errors.push(`Financial price provenance migration failed: ${err.message}`);
      throw err;
    }

    const duration = Date.now() - startTime;
    if (errors.length === 0) {
      await pool.query(
        `INSERT INTO public.schema_migration_state (id, revision, applied_at)
         VALUES (1, $1, NOW())
         ON CONFLICT (id) DO UPDATE
         SET revision = EXCLUDED.revision, applied_at = EXCLUDED.applied_at`,
        [CURRENT_MIGRATION_REVISION]
      );
    }
    console.log(`\n✅ All migrations completed in ${duration}ms`);

    return {
      success: errors.length === 0,
      timestamp: new Date(),
      duration,
      errors: errors.length > 0 ? errors : undefined,
    };
  } catch (error) {
    const duration = Date.now() - startTime;
    console.error(`\n❌ Migration sequence failed after ${duration}ms`);
    throw error;
  }
}

/**
 * Rollback migrations (safe operations)
 */
export async function rollbackMigrations(): Promise<MigrationResult> {
  const startTime = Date.now();
  const errors: string[] = [];

  try {
    console.log('🔄 Rolling back migrations...\n');

    try {
      await rollbackFinancialReconciliationRegistry();
    } catch (err: any) {
      errors.push(`Financial reconciliation registry rollback failed: ${err.message}`);
    }

    try {
      await rollbackTransactionalOutboxLeases();
    } catch (err: any) {
      errors.push(`Transactional outbox lease rollback failed: ${err.message}`);
    }

    try {
      await rollbackSelfCustodyRampWebhookInbox();
    } catch (err: any) {
      errors.push(`Self-custody ramp webhook inbox rollback failed: ${err.message}`);
    }

    try {
      await rollbackAuthSessionStore();
    } catch (err: any) {
      errors.push(`Auth session store rollback failed: ${err.message}`);
    }

    try {
      await rollbackWalletRegistrationHardening();
    } catch (err: any) {
      errors.push(`Wallet registration hardening rollback failed: ${err.message}`);
    }

    try {
      await rollbackPoolShareMarketplace();
    } catch (err: any) {
      errors.push(`Pool share marketplace rollback failed: ${err.message}`);
    }

    try {
      await rollbackPoolShareIdempotency();
    } catch (err: any) {
      errors.push(`Pool share idempotency rollback failed: ${err.message}`);
    }

    try {
      await rollbackNavOracleState();
    } catch (err: any) {
      errors.push(`NAV oracle state rollback failed: ${err.message}`);
    }

    try {
      await rollbackContributionGraphProofUniqueness();
    } catch (err: any) {
      errors.push(`Contribution proof uniqueness rollback failed: ${err.message}`);
    }

    try {
      await rollbackServiceAccountAccountingConstraints();
    } catch (err: any) {
      errors.push(`Service account accounting constraints rollback failed: ${err.message}`);
    }

    try {
      await rollbackExchangeFeeScheduleHistory();
    } catch (err: any) {
      errors.push(`Exchange fee schedule history rollback failed: ${err.message}`);
    }

    try {
      await rollbackValuationAssetCandidates();
    } catch (err: any) {
      errors.push(`Valuation asset candidates rollback failed: ${err.message}`);
    }

    try {
      await rollbackTop100ValuationAssets();
    } catch (err: any) {
      errors.push(`Top-100 valuation assets rollback failed: ${err.message}`);
    }

    try {
      await rollbackValuationAssets();
    } catch (err: any) {
      errors.push(`Valuation assets rollback failed: ${err.message}`);
    }

    try {
      await rollbackAuditLogConsolidation();
    } catch (err: any) {
      errors.push(`Audit log consolidation rollback failed: ${err.message}`);
    }

    try {
      await rollbackBlockchainTransactions();
    } catch (err: any) {
      errors.push(`Blockchain transactions rollback failed: ${err.message}`);
    }

    try {
      await rollbackPaymentIdempotencyConstraints();
    } catch (err: any) {
      errors.push(`Payment idempotency constraints rollback failed: ${err.message}`);
    }

    try {
      await rollbackCommandLogTable();
    } catch (err: any) {
      errors.push(`Command log rollback failed: ${err.message}`);
    }

    try {
      await rollbackEventDeadLettersTable();
    } catch (err: any) {
      errors.push(`Event dead letters rollback failed: ${err.message}`);
    }

    try {
      await rollbackProcessedEventsTable();
    } catch (err: any) {
      errors.push(`Processed events rollback failed: ${err.message}`);
    }

    try {
      await rollbackDomainEventsTable();
    } catch (err: any) {
      errors.push(`Domain events rollback failed: ${err.message}`);
    }

    try {
      await rollbackRewardRequestsTable();
    } catch (err: any) {
      errors.push(`Reward requests rollback failed: ${err.message}`);
    }

    try {
      await rollbackYukiWatchlists();
    } catch (err: any) {
      errors.push(`Yuki watchlists rollback failed: ${err.message}`);
    }

    try {
      await rollbackMonitoringMetricsTables();
    } catch (err: any) {
      errors.push(`Monitoring metrics rollback failed: ${err.message}`);
    }

    try {
      await rollbackTreasuryEventCursors();
    } catch (err: any) {
      errors.push(`Treasury event cursor rollback failed: ${err.message}`);
    }

    try {
      await rollbackWalletSessionIndexes();
    } catch (err: any) {
      errors.push(`Wallet session indexes rollback failed: ${err.message}`);
    }

    try {
      await rollbackTokenomicsTables();
    } catch (err: any) {
      errors.push(`Tokenomics rollback failed: ${err.message}`);
    }

    try {
      await rollbackInvestmentPoolsTables();
    } catch (err: any) {
      errors.push(`Investment pools rollback failed: ${err.message}`);
    }

    try {
      await rollbackTreasuryDomainTables();
    } catch (err: any) {
      errors.push(`Treasury domain rollback failed: ${err.message}`);
    }

    try {
      await rollbackVaultDomainTables();
    } catch (err: any) {
      errors.push(`Vault domain rollback failed: ${err.message}`);
    }

    try {
      await rollbackPaymentDomainTables();
    } catch (err: any) {
      errors.push(`Payment domain rollback failed: ${err.message}`);
    }

    try {      await rollbackPaymentSystemTables();
    } catch (err: any) {
      errors.push(`Payment system tables rollback failed: ${err.message}`);
    }

    try {
      await rollbackIdempotencyKeysTable();
    } catch (err: any) {
      errors.push(`Idempotency keys table rollback failed: ${err.message}`);
    }

    try {
      await rollbackRecoveryWorkflows();
    } catch (err: any) {
      errors.push(`Recovery workflows rollback failed: ${err.message}`);
    }

    try {
      await rollbackAgentSubscriptions();
    } catch (err: any) {
      errors.push(`Agent subscriptions rollback failed: ${err.message}`);
    }

    try {
      await rollbackCrossChainTables();
    } catch (err: any) {
      errors.push(`Cross-chain rollback failed: ${err.message}`);
    }

    try {
      await rollbackCEXTables();
    } catch (err: any) {
      errors.push(`CEX tables rollback failed: ${err.message}`);
    }

    try {
      await rollbackFuturesInfrastructure();
    } catch (err: any) {
      errors.push(`Futures infrastructure rollback failed: ${err.message}`);
    } 

    try {
      await rollbackStrategyTables();
    } catch (err: any) {
      errors.push(`Strategy schema rollback failed: ${err.message}`);
    }

    const duration = Date.now() - startTime;
    console.log(`\n✅ Rollback completed in ${duration}ms`);

    return {
      success: errors.length === 0,
      timestamp: new Date(),
      duration,
      errors: errors.length > 0 ? errors : undefined,
    };
  } catch (error) {
    const duration = Date.now() - startTime;
    console.error(`\n❌ Rollback failed after ${duration}ms`);
    throw error;
  }
}

/**
 * Rollback CEX migrations only (safe operation)
 * @deprecated Use rollbackMigrations() instead
 */
export async function rollbackCEXMigrations(): Promise<MigrationResult> {
  const startTime = Date.now();

  try {
    console.log('🔄 Rolling back CEX migrations...\n');
    // Futures infrastructure depends on cex_credentials, so roll it back first
    await rollbackFuturesInfrastructure();
    await rollbackCEXTables();

    const duration = Date.now() - startTime;
    console.log(`\n✅ Rollback completed in ${duration}ms`);

    return {
      success: true,
      timestamp: new Date(),
      duration,
    };
  } catch (error) {
    const duration = Date.now() - startTime;
    console.error(`\n❌ Rollback failed after ${duration}ms`);
    throw error;
  }
}

/**
 * Dry run - check migration without executing
 */
export async function dryRunMigrations(): Promise<{
  willCreate: string[];
  willModify: string[];
  risks: string[];
}> {
  return {
    willCreate: [
      // CEX tables
      'cex_prices',
      'cex_orders',
      'cex_credentials',
      'arbitrage_opportunities',
      'exchange_settings',
      // Cross-chain tables
      'cross_chain_chains',
      'cross_chain_tokens',
      'cross_chain_bridges',
      'cross_chain_dexes',
      'cross_chain_trading_pairs',
      'cross_chain_transfers',
      'cross_chain_swaps',
      // Agent network & indexer tables
      'dao_agent_subscriptions',
      'indexer_checkpoints',
      // Payment recovery tables
      'recovery_workflows',
      'manual_intervention_requests',
      // Idempotency tracking table
      'idempotency_keys',
      // Payment system supporting tables
      'circuit_breaker_states',
      'reversible_actions',
      'action_reversals',
      'action_approvals',
      // Blockchain transaction tracking
      'blockchain_transactions',
      'nav_oracle_state',
      'exchange_fee_schedule_history',
      'auth_sessions',
    ],
    willModify: [
      'pool_investments and pool_withdrawals (add: idempotency_key and per-user unique idempotency indexes)',
      'payment_sagas (add: wallet_from, wallet_to, vault_id, metadata)',
      'recovery_workflows (add: requires_user_consent, user_consent_granted)',
      'manual_intervention_requests (add: resolution_type, resolution_notes, resolved_at, resolved_by)',
    ],
    risks: [
      'Note: api_key_encrypted and api_secret_encrypted will store sensitive data - ensure encryption utility is configured',
      'Note: Ensure database user has sufficient permissions to create tables',
      'Note: Consider running migrations during maintenance window for production',
      'Note: Cross-chain transfers require bridge contracts to be deployed and configured',
      'Note: Agent subscriptions require smart contract event listener daemon processes',
      'Note: Circuit breaker states require multi-node consensus if deployed across multiple instances',
      'Note: Reversible actions require careful grace period and approval workflow management',
      'Note: Blockchain transaction tracking requires proper chain_id and status management',
    ],
  };
}

// Usage examples:
// npx ts-node -O '{"module":"commonjs"}' scripts/migrate.ts
// Or call directly in your application startup:
// if (process.env.RUN_MIGRATIONS === 'true') {
//   await runAllMigrations();
// }
