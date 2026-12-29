import { pool } from '../../db';

export async function migrateVoteIntegrity(): Promise<void> {
  await pool.query('ALTER TABLE votes ALTER COLUMN user_id DROP NOT NULL');

  await pool.query(`
    CREATE TABLE IF NOT EXISTS anonymous_vote_claims (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      proposal_id UUID NOT NULL REFERENCES proposals(id) ON DELETE CASCADE,
      voter_key VARCHAR(64) NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT NOW(),
      CONSTRAINT anonymous_vote_claims_proposal_voter_unique UNIQUE (proposal_id, voter_key)
    )
  `);

  const duplicates = await pool.query<{ duplicate_count: string }>(`
    SELECT COUNT(*)::text AS duplicate_count
    FROM (
      SELECT proposal_id, user_id
      FROM votes
      WHERE user_id <> 'guest'
      GROUP BY proposal_id, user_id
      HAVING COUNT(*) > 1
    ) duplicate_votes
  `);

  if (Number(duplicates.rows[0]?.duplicate_count ?? 0) > 0) {
    throw new Error(
      `Cannot enforce proposal vote uniqueness: ${duplicates.rows[0].duplicate_count} proposal/user pairs already have duplicate votes`
    );
  }

  const indexState = await pool.query<{ indisvalid: boolean }>(`
    SELECT index_state.indisvalid
    FROM pg_index index_state
    JOIN pg_class index_name ON index_name.oid = index_state.indexrelid
    WHERE index_name.relname = 'votes_proposal_user_unique'
  `);
  if (indexState.rows[0] && !indexState.rows[0].indisvalid) {
    await pool.query('DROP INDEX CONCURRENTLY votes_proposal_user_unique');
  }

  await pool.query(`
    CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS votes_proposal_user_unique
      ON votes (proposal_id, user_id)
      WHERE user_id IS NOT NULL AND user_id <> 'guest'
  `);
}
