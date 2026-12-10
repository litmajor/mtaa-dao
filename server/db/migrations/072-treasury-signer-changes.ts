import { pool } from '../../db';

/**
 * Every change to a treasury's signer set is recorded: who asked, which DAO vote named exactly this
 * change, the chain proposal that carried it out, and the signer set the chain reported afterwards.
 * Changes made by the signers without the platform are recorded too (no vote, executed_outside_platform).
 * Idempotent: it runs on every boot.
 */
export async function migrateTreasurySignerChanges(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`
      CREATE TABLE IF NOT EXISTS treasury_signer_changes (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        dao_id UUID NOT NULL REFERENCES daos(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        reason TEXT NOT NULL,
        status TEXT NOT NULL,
        requested_by TEXT,
        governance_proposal_id UUID REFERENCES proposals(id) ON DELETE RESTRICT,
        treasury_address TEXT NOT NULL,
        chain_id INTEGER NOT NULL,
        old_address TEXT,
        new_address TEXT,
        new_user_id TEXT,
        signer_name TEXT,
        new_threshold INTEGER,
        signers_before JSONB NOT NULL DEFAULT '[]'::jsonb,
        threshold_before INTEGER NOT NULL,
        signers_after JSONB,
        threshold_after INTEGER,
        impact JSONB NOT NULL DEFAULT '{}'::jsonb,
        onchain_proposal_id TEXT,
        proposal_tx_hash TEXT,
        proposal_block BIGINT,
        execution_tx_hash TEXT,
        execution_block BIGINT,
        executed_outside_platform BOOLEAN NOT NULL DEFAULT FALSE,
        failure_reason TEXT,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
        executed_at TIMESTAMP,
        CONSTRAINT treasury_signer_changes_kind_check CHECK (kind IN ('swap', 'add', 'remove', 'threshold')),
        CONSTRAINT treasury_signer_changes_status_check CHECK (status IN
          ('requested', 'proposed', 'executed', 'cancelled', 'expired', 'stale', 'reconciliation_required'))
      );
      -- One open change per DAO: every executed change bumps the signer epoch and voids the others.
      CREATE UNIQUE INDEX IF NOT EXISTS treasury_signer_changes_open_uq
        ON treasury_signer_changes (dao_id) WHERE status IN ('requested', 'proposed');
      -- A vote authorises one change; a change that went stale or was cancelled frees it for a retry.
      CREATE UNIQUE INDEX IF NOT EXISTS treasury_signer_changes_vote_uq
        ON treasury_signer_changes (governance_proposal_id)
        WHERE governance_proposal_id IS NOT NULL AND status IN ('requested', 'proposed', 'executed', 'reconciliation_required');
      CREATE UNIQUE INDEX IF NOT EXISTS treasury_signer_changes_chain_uq
        ON treasury_signer_changes (chain_id, lower(treasury_address), onchain_proposal_id) WHERE onchain_proposal_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS treasury_signer_changes_dao_idx ON treasury_signer_changes (dao_id, created_at DESC);
    `);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
