import { pool } from '../../db';

/**
 * Migration 083: Add the event identity fields used by transactionMonitor.
 */
export async function migrateVaultTransactionEventIndexing(): Promise<void> {
  await pool.query(`
    ALTER TABLE public.vault_transactions
      ADD COLUMN IF NOT EXISTS chain_id INTEGER,
      ADD COLUMN IF NOT EXISTS log_index INTEGER,
      ADD COLUMN IF NOT EXISTS event_key VARCHAR(160),
      ADD COLUMN IF NOT EXISTS block_hash VARCHAR(66);

    DROP INDEX IF EXISTS public.vault_tx_hash_idx;
    CREATE INDEX IF NOT EXISTS vault_tx_hash_idx
      ON public.vault_transactions (transaction_hash);

    CREATE UNIQUE INDEX IF NOT EXISTS vault_tx_event_key_idx
      ON public.vault_transactions (event_key)
      WHERE event_key IS NOT NULL;
  `);
}
