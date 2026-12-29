-- Step 3.2.1: Persist block_hash on vault_transactions for reorg canonicality verification
ALTER TABLE vault_transactions
  ADD COLUMN IF NOT EXISTS block_hash VARCHAR(66);
