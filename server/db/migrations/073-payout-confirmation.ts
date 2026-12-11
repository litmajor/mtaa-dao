import { pool } from '../../db';

/**
 * Closing a ledger payout: the person who was paid confirms receipt (or an officer other than the one who
 * recorded it, when the payee is outside the DAO). Applies to payouts from approved proposals and to
 * rotation cycles paid by hand. Adds columns only; idempotent, so it is safe on every boot.
 */
export async function migratePayoutConfirmation(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`
      ALTER TABLE treasury_withdrawals
        ADD COLUMN IF NOT EXISTS confirmation_status TEXT,
        ADD COLUMN IF NOT EXISTS confirmation_kind TEXT,
        ADD COLUMN IF NOT EXISTS confirmed_by TEXT,
        ADD COLUMN IF NOT EXISTS confirmed_at TIMESTAMP,
        ADD COLUMN IF NOT EXISTS disputed_at TIMESTAMP,
        ADD COLUMN IF NOT EXISTS dispute_reason TEXT;
      ALTER TABLE dao_rotation_cycles
        ADD COLUMN IF NOT EXISTS recipient_confirmed_at TIMESTAMP,
        ADD COLUMN IF NOT EXISTS recipient_disputed_at TIMESTAMP,
        ADD COLUMN IF NOT EXISTS recipient_dispute_reason TEXT;
    `);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
