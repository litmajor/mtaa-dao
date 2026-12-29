import { pool } from '../../db';

/**
 * Migration 081: Retire legacy custodial key storage tables.
 *
 * MtaaDAO is strictly non-custodial: client-side encrypted keystore blobs live
 * in `wallet_vault_backups` (`shared/walletVaultSchema.ts`), and the platform
 * never stores server-decryptable private keys or seed phrases.
 */
export async function migrateRetireLegacyKeyTables(): Promise<void> {
  await pool.query(`
    DROP TABLE IF EXISTS wallet_private_keys CASCADE;
    DROP TABLE IF EXISTS wallet_seed_phrases CASCADE;
  `);
}
