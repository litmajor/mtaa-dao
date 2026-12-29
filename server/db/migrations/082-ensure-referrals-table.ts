import { pool } from '../../db';

/**
 * Migration 082: Ensure `referrals` table exists with the camelCase columns
 * expected by `server/routes/referral-rewards.ts`, `auth_register.ts`, and
 * `invitation_service.ts`.
 */
export async function migrateEnsureReferralsTable(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS referrals (
      "id" varchar PRIMARY KEY,
      "referrerId" varchar NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "referredUserId" varchar NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "isActive" boolean NOT NULL DEFAULT false,
      "createdAt" timestamp with time zone NOT NULL DEFAULT now()
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_referrals_referrer_referred
      ON referrals ("referrerId", "referredUserId");

    CREATE INDEX IF NOT EXISTS idx_referrals_referrer_created
      ON referrals ("referrerId", "createdAt");
  `);
}
