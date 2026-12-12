import { pool } from '../../db';

/**
 * M-Pesa payout outcomes the platform could not match to what it expected: a callback for a payout it has no
 * record of, or a success that arrives after the payout was marked failed. They are kept, not dropped, so an
 * officer can reconcile them against the M-Pesa statement. Also records who resolved a stuck payout.
 * Adds only; idempotent, so it is safe on every boot.
 */
export async function migratePayoutAnomalies(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`
      CREATE TABLE IF NOT EXISTS payout_anomalies (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        kind TEXT NOT NULL,
        dao_id UUID,
        payout_id UUID,
        conversation_id TEXT,
        originator_conversation_id TEXT,
        payload JSONB NOT NULL DEFAULT '{}'::jsonb,
        status TEXT NOT NULL DEFAULT 'open',
        resolved_by TEXT,
        resolution_note TEXT,
        resolved_at TIMESTAMP,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS payout_anomalies_open_idx ON payout_anomalies (dao_id, status);
      -- one record per callback conversation and kind, so Safaricom retrying a callback does not pile up rows
      CREATE UNIQUE INDEX IF NOT EXISTS payout_anomalies_dedupe_idx
        ON payout_anomalies (kind, COALESCE(originator_conversation_id, ''), COALESCE(conversation_id, ''));
      ALTER TABLE dao_rotation_payouts
        ADD COLUMN IF NOT EXISTS resolved_by TEXT,
        ADD COLUMN IF NOT EXISTS resolution_note TEXT;
    `);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
