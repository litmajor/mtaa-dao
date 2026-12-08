import { pool } from '../../db';

/**
 * Treasury deployment becomes a recorded job.
 *  - status gains 'failed'
 *  - expected_signers / post_deploy_config hold what the deployment must match and what to do after
 *  - locked_until + attempts make recovery safe to run from several places
 *  - verified_at / deployment_block / failure_reason record the read-back result
 * Idempotent: it runs on every boot.
 */
export async function migrateTreasuryDeploymentJobs(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`
      ALTER TABLE dao_treasury_deployments
        ADD COLUMN IF NOT EXISTS expected_signers JSONB,
        ADD COLUMN IF NOT EXISTS post_deploy_config JSONB,
        ADD COLUMN IF NOT EXISTS post_deploy_started_at TIMESTAMP,
        ADD COLUMN IF NOT EXISTS locked_until TIMESTAMP,
        ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS verified_at TIMESTAMP,
        ADD COLUMN IF NOT EXISTS deployment_block BIGINT,
        ADD COLUMN IF NOT EXISTS failure_reason TEXT;

      ALTER TABLE dao_treasury_deployments DROP CONSTRAINT IF EXISTS dao_treasury_deployments_status_check;
      ALTER TABLE dao_treasury_deployments ADD CONSTRAINT dao_treasury_deployments_status_check
        CHECK (status IN ('not_deployed', 'deployment_pending', 'deployed', 'failed'));
    `);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
