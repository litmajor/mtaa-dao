import { pool } from '../../db';

/**
 * Live (on-chain) rotation: the module's events as the platform saw them, a cursor per treasury, and each
 * member's standing in the DAO after missed contributions. Adds only; idempotent, so it is safe on every boot.
 */
export async function migrateRotationLive(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`
      CREATE TABLE IF NOT EXISTS rotation_live_events (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        dao_id UUID NOT NULL,
        treasury_address TEXT NOT NULL,
        chain_id INTEGER NOT NULL,
        event_name TEXT NOT NULL,
        cycle INTEGER,
        member_wallet TEXT,
        user_id TEXT,
        amount NUMERIC(38,18),
        tx_hash TEXT NOT NULL,
        log_index INTEGER NOT NULL,
        block_number BIGINT NOT NULL,
        data JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        UNIQUE (tx_hash, log_index)
      );
      CREATE INDEX IF NOT EXISTS rotation_live_events_dao_idx ON rotation_live_events (dao_id, block_number);
      CREATE TABLE IF NOT EXISTS rotation_live_cursors (
        treasury_address TEXT PRIMARY KEY,
        chain_id INTEGER NOT NULL,
        last_block BIGINT NOT NULL DEFAULT 0,
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS dao_member_standing (
        dao_id UUID NOT NULL,
        user_id TEXT NOT NULL,
        missed_total INTEGER NOT NULL DEFAULT 0,
        restricted BOOLEAN NOT NULL DEFAULT FALSE,
        restricted_at TIMESTAMP,
        restricted_reason TEXT,
        elder_blocked_until TIMESTAMP,
        skip_next_rotation BOOLEAN NOT NULL DEFAULT FALSE,
        demoted_from TEXT,
        restored_by TEXT,
        restored_note TEXT,
        restored_at TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
        PRIMARY KEY (dao_id, user_id)
      );
      -- one miss is counted once, however many times the chain is read
      CREATE TABLE IF NOT EXISTS dao_member_misses (
        dao_id UUID NOT NULL,
        user_id TEXT NOT NULL,
        treasury_address TEXT NOT NULL,
        cycle INTEGER NOT NULL,
        tx_hash TEXT NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        PRIMARY KEY (dao_id, user_id, treasury_address, cycle, tx_hash)
      );
    `);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
