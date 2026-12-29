-- Step 3.2: Multi-event transaction indexing & durable replay-safe eventKey for vault_transactions
ALTER TABLE vault_transactions
  ADD COLUMN IF NOT EXISTS chain_id INTEGER,
  ADD COLUMN IF NOT EXISTS log_index INTEGER,
  ADD COLUMN IF NOT EXISTS event_key VARCHAR(160);

-- Replace single-txHash unique index with non-unique index so multiple events in one tx are supported
DROP INDEX IF EXISTS vault_tx_hash_idx;
CREATE INDEX IF NOT EXISTS vault_tx_hash_idx ON vault_transactions (transaction_hash);

-- Durable uniqueness key: "<chainId>:<txHash>:<logIndex>"
CREATE UNIQUE INDEX IF NOT EXISTS vault_tx_event_key_idx
  ON vault_transactions (event_key)
  WHERE event_key IS NOT NULL;
