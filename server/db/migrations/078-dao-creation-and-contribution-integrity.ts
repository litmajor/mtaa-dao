import { pool } from '../../db';

export async function migrateDaoCreationIntegrity(): Promise<void> {
  const duplicates = await pool.query<{ duplicate_count: string }>(`
    SELECT COUNT(*)::text AS duplicate_count
    FROM (
      SELECT dao_id
      FROM dao_creation_tracker
      GROUP BY dao_id
      HAVING COUNT(*) > 1
    ) duplicate_records
  `);

  if (Number(duplicates.rows[0]?.duplicate_count ?? 0) > 0) {
    throw new Error(
      `Cannot enforce one DAO creation record per DAO: ${duplicates.rows[0].duplicate_count} DAOs have duplicate tracker rows`
    );
  }

  const indexState = await pool.query<{ indisvalid: boolean }>(`
    SELECT index_state.indisvalid
    FROM pg_index index_state
    JOIN pg_class index_name ON index_name.oid = index_state.indexrelid
    WHERE index_name.relname = 'dao_creation_tracker_dao_unique'
  `);
  if (indexState.rows[0] && !indexState.rows[0].indisvalid) {
    await pool.query('DROP INDEX CONCURRENTLY dao_creation_tracker_dao_unique');
  }

  await pool.query(`
    CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS dao_creation_tracker_dao_unique
      ON dao_creation_tracker (dao_id)
  `);
}
