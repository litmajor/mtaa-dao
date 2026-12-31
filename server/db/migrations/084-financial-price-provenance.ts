import { pool } from '../../db';

/**
 * Migration 084: preserve valuation provenance and precision for price history
 * and P2P USD-equivalent records. Existing rows remain explicitly unknown.
 */
export async function migrateFinancialPriceProvenance(): Promise<void> {
  await pool.query(`
    ALTER TABLE public.asset_price_history
      ALTER COLUMN price_usd TYPE NUMERIC(24, 8) USING price_usd::numeric,
      ADD COLUMN IF NOT EXISTS valuation_kind VARCHAR(16),
      ADD COLUMN IF NOT EXISTS source_identity TEXT,
      ADD COLUMN IF NOT EXISTS source_dependencies JSONB,
      ADD COLUMN IF NOT EXISTS observed_at TIMESTAMP,
      ADD COLUMN IF NOT EXISTS policy_version TEXT,
      ADD COLUMN IF NOT EXISTS source_evidence JSONB;

    CREATE INDEX IF NOT EXISTS idx_asset_price_history_valuation_latest
      ON public.asset_price_history (asset_symbol, valuation_kind, recorded_at);

    ALTER TABLE public.p2p_transfers
      ALTER COLUMN amount_usd TYPE NUMERIC(24, 8) USING amount_usd::numeric,
      ADD COLUMN IF NOT EXISTS amount_token NUMERIC(24, 8),
      ADD COLUMN IF NOT EXISTS valuation_price_usd NUMERIC(24, 8),
      ADD COLUMN IF NOT EXISTS valuation_source_identity TEXT,
      ADD COLUMN IF NOT EXISTS valuation_source_dependencies JSONB,
      ADD COLUMN IF NOT EXISTS valuation_observed_at TIMESTAMP,
      ADD COLUMN IF NOT EXISTS valuation_policy_version TEXT;
  `);
}
