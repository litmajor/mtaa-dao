import { pool } from '../../db';

/**
 * Switching a treasury from ledger mode to live mode is one-way, so each attempt is recorded:
 * who asked, which DAO vote allowed it, the readiness checks at the time, the chain proposal that
 * carried it out, and when the chain confirmed it. Idempotent: it runs on every boot.
 */
export async function migrateTreasuryActivations(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`
      CREATE TABLE IF NOT EXISTS treasury_activations (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        dao_id UUID NOT NULL REFERENCES daos(id) ON DELETE CASCADE,
        status TEXT NOT NULL,
        requested_by TEXT NOT NULL,
        governance_proposal_id UUID NOT NULL REFERENCES proposals(id) ON DELETE RESTRICT,
        treasury_address TEXT NOT NULL,
        chain_id INTEGER NOT NULL,
        onchain_proposal_id TEXT,
        proposal_tx_hash TEXT,
        proposal_block BIGINT,
        activation_tx_hash TEXT,
        activation_block BIGINT,
        activated_outside_platform BOOLEAN NOT NULL DEFAULT FALSE,
        readiness JSONB NOT NULL DEFAULT '{}'::jsonb,
        ledger_balance_snapshot TEXT,
        failure_reason TEXT,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
        activated_at TIMESTAMP,
        CONSTRAINT treasury_activations_status_check CHECK (status IN ('requested', 'proposed', 'activated', 'cancelled', 'failed'))
      );
      CREATE UNIQUE INDEX IF NOT EXISTS treasury_activations_open_uq
        ON treasury_activations (dao_id) WHERE status IN ('requested', 'proposed');
      CREATE UNIQUE INDEX IF NOT EXISTS treasury_activations_activated_uq
        ON treasury_activations (dao_id) WHERE status = 'activated';
      CREATE UNIQUE INDEX IF NOT EXISTS treasury_activations_vote_uq
        ON treasury_activations (governance_proposal_id) WHERE status IN ('requested', 'proposed', 'activated');
      CREATE UNIQUE INDEX IF NOT EXISTS treasury_activations_chain_uq
        ON treasury_activations (chain_id, lower(treasury_address), onchain_proposal_id) WHERE onchain_proposal_id IS NOT NULL;
    `);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
