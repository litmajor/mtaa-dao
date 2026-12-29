import { pool } from '../../db';

export async function migrateDaoSpawnIdempotency(): Promise<void> {
  await pool.query(`
    ALTER TABLE dao_creation_tracker
      ADD COLUMN IF NOT EXISTS spawn_reference VARCHAR
  `);

  const duplicates = await pool.query<{ duplicate_count: string }>(`
    SELECT COUNT(*)::text AS duplicate_count
    FROM (
      SELECT spawn_reference
      FROM dao_creation_tracker
      WHERE spawn_reference IS NOT NULL
      GROUP BY spawn_reference
      HAVING COUNT(*) > 1
    ) duplicate_references
  `);
  if (Number(duplicates.rows[0]?.duplicate_count ?? 0) > 0) {
    throw new Error(
      `Cannot enforce DAO spawn idempotency: ${duplicates.rows[0].duplicate_count} spawn references already have duplicate tracker rows`
    );
  }

  const indexState = await pool.query<{ indisvalid: boolean }>(`
    SELECT index_state.indisvalid
    FROM pg_index index_state
    JOIN pg_class index_name ON index_name.oid = index_state.indexrelid
    WHERE index_name.relname = 'dao_creation_tracker_spawn_reference_unique'
  `);
  if (indexState.rows[0] && !indexState.rows[0].indisvalid) {
    await pool.query('DROP INDEX CONCURRENTLY dao_creation_tracker_spawn_reference_unique');
  }

  await pool.query(`
    CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS dao_creation_tracker_spawn_reference_unique
      ON dao_creation_tracker (spawn_reference)
      WHERE spawn_reference IS NOT NULL
  `);
}
