import { pool } from '../../db';

export async function migrateDaoTreasuryControls(): Promise<void> {
  const requiredTables = await pool.query<{ table_name: string; exists: boolean }>(`
    SELECT table_name, to_regclass('public.' || table_name) IS NOT NULL AS exists
    FROM unnest(ARRAY['daos', 'multisig_wallets', 'users']) AS required(table_name)
  `);
  const missingTables = requiredTables.rows
    .filter((table) => !table.exists)
    .map((table) => table.table_name);
  if (missingTables.length > 0) {
    throw new Error(
      `Cannot apply DAO treasury controls before required tables exist: ${missingTables.join(', ')}`,
    );
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.treasury_limits (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      dao_id UUID NOT NULL REFERENCES public.daos(id) ON DELETE CASCADE,
      daily_cap_percentage NUMERIC(5, 2) NOT NULL DEFAULT 10,
      daily_cap_usd NUMERIC(18, 2),
      monthly_cap_usd NUMERIC(18, 2),
      single_transfer_max_percentage NUMERIC(5, 2) NOT NULL DEFAULT 5,
      single_transfer_max_usd NUMERIC(18, 2),
      multisig_threshold_usd NUMERIC(18, 2) NOT NULL DEFAULT 10000,
      multisig_required_signatures INTEGER NOT NULL DEFAULT 2,
      multisig_window_days INTEGER NOT NULL DEFAULT 7,
      updated_by VARCHAR REFERENCES public.users(id),
      updated_at TIMESTAMP DEFAULT NOW(),
      created_at TIMESTAMP DEFAULT NOW()
    )
  `);

  const activeMultisigDuplicates = await pool.query<{
    dao_id: string;
    contract_addresses: string[];
  }>(`
    SELECT dao_id, array_agg(contract_address ORDER BY contract_address) AS contract_addresses
    FROM public.multisig_wallets
    WHERE is_active = TRUE
    GROUP BY dao_id
    HAVING COUNT(*) > 1
  `);
  if (activeMultisigDuplicates.rows.length > 0) {
    const details = activeMultisigDuplicates.rows
      .map((row) => `${row.dao_id}: ${row.contract_addresses.join(', ')}`)
      .join('; ');
    throw new Error(
      `Cannot enforce one active treasury multisig per DAO until existing duplicates are reviewed: ${details}`,
    );
  }

  const treasuryLimitDuplicates = await pool.query<{ dao_id: string; row_count: number }>(`
    SELECT dao_id, COUNT(*)::integer AS row_count
    FROM public.treasury_limits
    GROUP BY dao_id
    HAVING COUNT(*) > 1
  `);
  if (treasuryLimitDuplicates.rows.length > 0) {
    const details = treasuryLimitDuplicates.rows
      .map((row) => `${row.dao_id}: ${row.row_count} rows`)
      .join('; ');
    throw new Error(`Cannot enforce one treasury policy per DAO until duplicates are reviewed: ${details}`);
  }

  await pool.query(`
    ALTER TABLE public.treasury_limits
      ADD COLUMN IF NOT EXISTS daily_cap_usd NUMERIC(18, 2),
      ADD COLUMN IF NOT EXISTS monthly_cap_usd NUMERIC(18, 2),
      ADD COLUMN IF NOT EXISTS single_transfer_max_usd NUMERIC(18, 2);

    UPDATE public.treasury_limits AS limits
    SET daily_cap_usd = COALESCE(daos.treasury_daily_limit, 10000)
    FROM public.daos AS daos
    WHERE limits.dao_id = daos.id
      AND limits.daily_cap_usd IS NULL;

    UPDATE public.treasury_limits AS limits
    SET monthly_cap_usd = daos.treasury_monthly_budget
    FROM public.daos AS daos
    WHERE limits.dao_id = daos.id
      AND limits.monthly_cap_usd IS NULL
      AND daos.treasury_monthly_budget IS NOT NULL;

    UPDATE public.treasury_limits
    SET daily_cap_usd = 10000
    WHERE daily_cap_usd IS NULL;

    ALTER TABLE public.treasury_limits
      ALTER COLUMN daily_cap_usd SET DEFAULT 10000,
      ALTER COLUMN daily_cap_usd SET NOT NULL,
      ALTER COLUMN single_transfer_max_percentage SET DEFAULT 5;

    CREATE UNIQUE INDEX IF NOT EXISTS treasury_limits_dao_id_unique_idx
      ON public.treasury_limits (dao_id);

    CREATE UNIQUE INDEX IF NOT EXISTS multisig_wallets_one_active_per_dao_uq
      ON public.multisig_wallets (dao_id)
      WHERE is_active = TRUE;
  `);
}
