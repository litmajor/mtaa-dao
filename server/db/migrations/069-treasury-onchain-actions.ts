import { pool } from '../../db';

/**
 * Every transaction a signer sends to a DAO treasury from their own wallet, as the backend saw it.
 * State: submitted -> included -> confirmed -> reconciled (failed if the transaction reverted).
 * Idempotent: it runs on every boot.
 */
export async function migrateTreasuryOnchainActions(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`
      CREATE TABLE IF NOT EXISTS treasury_onchain_actions (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        dao_id UUID NOT NULL REFERENCES daos(id) ON DELETE CASCADE,
        user_id VARCHAR NOT NULL,
        chain_id INTEGER NOT NULL,
        treasury_address TEXT NOT NULL,
        tx_hash TEXT NOT NULL,
        from_address TEXT NOT NULL,
        action TEXT NOT NULL,
        proposal_id TEXT,
        args JSONB,
        state TEXT NOT NULL DEFAULT 'submitted',
        block_number BIGINT,
        confirmations INTEGER NOT NULL DEFAULT 0,
        failure_reason TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW(),
        CONSTRAINT treasury_onchain_actions_state_check
          CHECK (state IN ('submitted', 'included', 'confirmed', 'reconciled', 'failed'))
      );
      CREATE UNIQUE INDEX IF NOT EXISTS treasury_onchain_actions_tx_uq ON treasury_onchain_actions (chain_id, tx_hash);
      CREATE INDEX IF NOT EXISTS treasury_onchain_actions_dao_idx ON treasury_onchain_actions (dao_id, proposal_id);
      CREATE INDEX IF NOT EXISTS treasury_onchain_actions_state_idx ON treasury_onchain_actions (state);
    `);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
