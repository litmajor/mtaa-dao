import { pool } from '../../db';

// These tables were only defined in the legacy SQL folder, which neither db:push
// nor the migration runner applies.
export async function migrateP2pTransfers() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS p2p_transfers (
      id SERIAL PRIMARY KEY,
      transfer_id TEXT NOT NULL CONSTRAINT p2p_transfers_transfer_id_unique UNIQUE,
      sender_id TEXT NOT NULL,
      receiver_id TEXT NOT NULL,
      amount_usd DECIMAL(20, 2) NOT NULL,
      amount_kes DECIMAL(20, 2) NOT NULL,
      currency TEXT NOT NULL DEFAULT 'cUSD',
      status TEXT NOT NULL DEFAULT 'pending',
      sender_kyc_tier TEXT NOT NULL,
      receiver_kyc_tier TEXT NOT NULL,
      sender_daily_limit DECIMAL(20, 2) NOT NULL,
      sender_monthly_limit DECIMAL(20, 2) NOT NULL,
      sender_daily_used DECIMAL(20, 2) NOT NULL,
      sender_monthly_used DECIMAL(20, 2) NOT NULL,
      reference TEXT,
      idempotency_key TEXT NOT NULL CONSTRAINT p2p_transfers_idempotency_key_unique UNIQUE,
      metadata JSONB,
      completed_at TIMESTAMP,
      failed_reason TEXT,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );
    -- Tables created from the old SQL may predate the idempotency key.
    ALTER TABLE p2p_transfers ADD COLUMN IF NOT EXISTS idempotency_key TEXT;
    CREATE UNIQUE INDEX IF NOT EXISTS p2p_transfers_idempotency_key_unique
      ON p2p_transfers (idempotency_key);
    CREATE INDEX IF NOT EXISTS idx_p2p_sender ON p2p_transfers (sender_id);
    CREATE INDEX IF NOT EXISTS idx_p2p_receiver ON p2p_transfers (receiver_id);

    CREATE TABLE IF NOT EXISTS unified_transaction_limits (
      id SERIAL PRIMARY KEY,
      user_id TEXT NOT NULL,
      transaction_date DATE NOT NULL,
      daily_deposit_volume DECIMAL(20, 2) DEFAULT 0,
      daily_withdrawal_volume DECIMAL(20, 2) DEFAULT 0,
      daily_p2p_sent_volume DECIMAL(20, 2) DEFAULT 0,
      daily_total_volume DECIMAL(20, 2) DEFAULT 0,
      monthly_deposit_volume DECIMAL(20, 2) DEFAULT 0,
      monthly_withdrawal_volume DECIMAL(20, 2) DEFAULT 0,
      monthly_p2p_sent_volume DECIMAL(20, 2) DEFAULT 0,
      monthly_total_volume DECIMAL(20, 2) DEFAULT 0,
      last_reset_daily TIMESTAMP DEFAULT NOW(),
      last_reset_monthly TIMESTAMP DEFAULT NOW(),
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );
  `);
}

export async function rollbackP2pTransfers() {
  // Intentionally empty: these tables hold financial records.
}
