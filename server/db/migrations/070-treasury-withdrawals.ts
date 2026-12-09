import { pool } from '../../db';

/**
 * One record per approved withdrawal instruction. It ties together the internal proposal, the
 * execution queue row, the financial operation, and (for on-chain treasuries) the chain proposal
 * and its transactions. settlement_mode is fixed when the row is created, so the ledger path and the
 * chain path can never both settle the same instruction.
 * Idempotent: it runs on every boot.
 */
export async function migrateTreasuryWithdrawals(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`
      CREATE TABLE IF NOT EXISTS treasury_withdrawals (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        dao_id UUID NOT NULL REFERENCES daos(id) ON DELETE CASCADE,
        proposal_id UUID NOT NULL REFERENCES proposals(id) ON DELETE RESTRICT,
        execution_id UUID,
        operation_id UUID REFERENCES financial_operations(id) ON DELETE RESTRICT,
        settlement_mode TEXT NOT NULL,
        state TEXT NOT NULL,
        recipient TEXT NOT NULL,
        amount NUMERIC(78,18) NOT NULL,
        currency TEXT NOT NULL,
        treasury_address TEXT,
        chain_id INTEGER,
        onchain_proposal_id TEXT,
        proposal_tx_hash TEXT,
        proposal_block BIGINT,
        execution_tx_hash TEXT,
        execution_block BIGINT,
        confirmations INTEGER NOT NULL DEFAULT 0,
        evidence_type TEXT,
        evidence_reference TEXT,
        settled_by TEXT,
        attempt INTEGER NOT NULL DEFAULT 1,
        history JSONB NOT NULL DEFAULT '[]'::jsonb,
        created_by TEXT NOT NULL,
        failure_reason TEXT,
        settled_at TIMESTAMP,
        reconciled_at TIMESTAMP,
        accounted_at TIMESTAMP,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
        CONSTRAINT treasury_withdrawals_mode_check CHECK (settlement_mode IN ('ledger', 'onchain')),
        CONSTRAINT treasury_withdrawals_amount_check CHECK (amount > 0),
        CONSTRAINT treasury_withdrawals_state_check CHECK (state IN (
          'authorized', 'awaiting_chain', 'proposed', 'execution_submitted', 'execution_included',
          'confirmed', 'reconciled', 'settled', 'failed', 'cancelled', 'expired', 'reconciliation_required'
        )),
        CONSTRAINT treasury_withdrawals_onchain_check CHECK (
          settlement_mode = 'ledger' OR (treasury_address IS NOT NULL AND chain_id IS NOT NULL)
        )
      );
      CREATE UNIQUE INDEX IF NOT EXISTS treasury_withdrawals_proposal_uq ON treasury_withdrawals (proposal_id);
      CREATE UNIQUE INDEX IF NOT EXISTS treasury_withdrawals_chain_proposal_uq
        ON treasury_withdrawals (chain_id, lower(treasury_address), onchain_proposal_id)
        WHERE onchain_proposal_id IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS treasury_withdrawals_evidence_uq
        ON treasury_withdrawals (dao_id, evidence_reference) WHERE evidence_reference IS NOT NULL;
      CREATE INDEX IF NOT EXISTS treasury_withdrawals_open_idx ON treasury_withdrawals (state);
      CREATE INDEX IF NOT EXISTS treasury_withdrawals_dao_idx ON treasury_withdrawals (dao_id, created_at);
    `);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
