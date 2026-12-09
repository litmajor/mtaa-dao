import { pool } from '../../db';

export async function migrateWalletVerificationAndFounderAdmin(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`
      ALTER TABLE users ADD COLUMN IF NOT EXISTS wallet_verified_at timestamp;

      UPDATE dao_memberships m
      SET role = 'admin', updated_at = now()
      FROM daos d
      WHERE m.dao_id = d.id
        AND m.user_id = d.founder_id
        AND m.role = 'elder'
        AND m.is_admin = true
        AND m.status = 'approved';

      DROP INDEX IF EXISTS wallets_user_currency_type_active_uq;
      CREATE UNIQUE INDEX IF NOT EXISTS wallets_user_currency_type_active_uq
        ON wallets (user_id, currency, wallet_type)
        WHERE is_active = true AND dao_id IS NULL;
    `);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}