import { pool } from '../../db';

export async function migrateContributionIdempotency(): Promise<void> {
  const duplicates = await pool.query<{ duplicate_count: string }>(`
    SELECT COUNT(*)::text AS duplicate_count
    FROM (
      SELECT dao_id, contributor_id, lower(metadata->>'idempotencyKey')
      FROM dao_contributions
      WHERE nullif(metadata->>'idempotencyKey', '') IS NOT NULL
      GROUP BY dao_id, contributor_id, lower(metadata->>'idempotencyKey')
      HAVING COUNT(*) > 1
    ) duplicate_keys
  `);

  if (Number(duplicates.rows[0]?.duplicate_count ?? 0) > 0) {
    throw new Error(
      `Cannot enforce contribution idempotency: ${duplicates.rows[0].duplicate_count} DAO/key pairs already have duplicate records`
    );
  }

  await pool.query('DROP INDEX CONCURRENTLY IF EXISTS public.dao_contributions_idempotency_key_unique');

  await pool.query(`
    CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS dao_contributions_idempotency_key_unique
      ON dao_contributions (dao_id, contributor_id, lower(metadata->>'idempotencyKey'))
      WHERE nullif(metadata->>'idempotencyKey', '') IS NOT NULL
  `);
}
