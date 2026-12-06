BEGIN;

-- Wallets are only trusted as an identity once the owner has signed a challenge.
-- Existing links stay unverified until the user signs again.
ALTER TABLE users ADD COLUMN IF NOT EXISTS wallet_verified_at timestamp;

-- Founders of DAOs created before the admin role was assigned.
UPDATE dao_memberships m
SET role = 'admin', updated_at = now()
FROM daos d
WHERE m.dao_id = d.id
  AND m.user_id = d.founder_id
  AND m.role = 'elder'
  AND m.is_admin = true
  AND m.status = 'approved';

-- One active wallet per user, currency and type applied to DAO wallets too, so a
-- founder could only ever create one DAO. Scope it to personal wallets.
DROP INDEX IF EXISTS wallets_user_currency_type_active_uq;
CREATE UNIQUE INDEX wallets_user_currency_type_active_uq
  ON wallets (user_id, currency, wallet_type)
  WHERE is_active = true AND dao_id IS NULL;

COMMIT;
