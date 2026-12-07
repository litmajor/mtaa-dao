import { pool } from '../../db';

/**
 * Canonical wallet model.
 *  - wallets: an address and its verified owner. Currency is no longer identity.
 *  - blockchain_networks: chain registry. Celo transacts; other EVM chains are read-only.
 *  - wallet_networks: which networks a wallet is enabled on.
 *  - dao_treasury_deployments: DAO-owned treasury with explicit deployment state.
 */
export async function migrateWalletCanonicalModel(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    await client.query(`
      CREATE TABLE IF NOT EXISTS blockchain_networks (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        chain_id INTEGER NOT NULL UNIQUE,
        chain_name VARCHAR(100) NOT NULL UNIQUE,
        display_name VARCHAR(100) NOT NULL,
        native_token VARCHAR(20) NOT NULL,
        rpc_url TEXT NOT NULL,
        rpc_backup_url TEXT,
        block_explorer_url TEXT,
        currency VARCHAR(10) DEFAULT 'USD',
        decimals INTEGER DEFAULT 18,
        gas_estimate NUMERIC(20,8),
        block_time INTEGER,
        finality INTEGER,
        is_active BOOLEAN DEFAULT true,
        is_testnet BOOLEAN DEFAULT false,
        maintenance_mode BOOLEAN DEFAULT false,
        logo_url VARCHAR(500),
        metadata JSONB DEFAULT '{}',
        created_at TIMESTAMP DEFAULT now(),
        updated_at TIMESTAMP DEFAULT now()
      );
      ALTER TABLE blockchain_networks ADD COLUMN IF NOT EXISTS transactions_enabled BOOLEAN NOT NULL DEFAULT false;
    `);

    // Celo is the only network MtaaDAO sends transactions on. The others are read-only
    // until each has transaction, reconciliation and security support.
    const networks: Array<[number, string, string, string, string, boolean]> = [
      [42220, 'celo', 'Celo', 'CELO', 'https://celoscan.io', true],
      [1, 'ethereum', 'Ethereum', 'ETH', 'https://etherscan.io', false],
      [137, 'polygon', 'Polygon', 'POL', 'https://polygonscan.com', false],
      [42161, 'arbitrum', 'Arbitrum One', 'ETH', 'https://arbiscan.io', false],
      [10, 'optimism', 'Optimism', 'ETH', 'https://optimistic.etherscan.io', false],
      [8453, 'base', 'Base', 'ETH', 'https://basescan.org', false],
      [43114, 'avalanche', 'Avalanche C-Chain', 'AVAX', 'https://snowtrace.io', false],
      [56, 'bsc', 'BNB Smart Chain', 'BNB', 'https://bscscan.com', false],
    ];
    for (const [chainId, name, display, token, explorer, tx] of networks) {
      // RPC endpoints come from the environment (chainBalanceReader); the registry holds a placeholder.
      await client.query(
        `INSERT INTO blockchain_networks (chain_id, chain_name, display_name, native_token, rpc_url, block_explorer_url, transactions_enabled)
         VALUES ($1, $2, $3, $4, '', $5, $6)
         ON CONFLICT (chain_id) DO NOTHING`,
        [chainId, name, display, token, explorer, tx],
      );
    }

    await client.query(`
      ALTER TABLE wallets ADD COLUMN IF NOT EXISTS verified_at TIMESTAMP;
      ALTER TABLE wallets ADD COLUMN IF NOT EXISTS verification_method VARCHAR(32);
      DROP INDEX IF EXISTS wallets_user_currency_type_active_uq;

      CREATE TABLE IF NOT EXISTS wallet_networks (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        wallet_id UUID NOT NULL REFERENCES wallets(id) ON DELETE CASCADE,
        chain_id INTEGER NOT NULL REFERENCES blockchain_networks(chain_id),
        status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
        verified_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT now()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS wallet_networks_wallet_chain_uq ON wallet_networks (wallet_id, chain_id);

      CREATE TABLE IF NOT EXISTS dao_treasury_deployments (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        dao_id UUID NOT NULL REFERENCES daos(id) ON DELETE CASCADE,
        chain_id INTEGER NOT NULL REFERENCES blockchain_networks(chain_id),
        address VARCHAR(255),
        status VARCHAR(24) NOT NULL DEFAULT 'not_deployed'
          CHECK (status IN ('not_deployed', 'deployment_pending', 'deployed')),
        control_type VARCHAR(24) NOT NULL DEFAULT 'application_approval'
          CHECK (control_type IN ('application_approval', 'onchain_multisig')),
        required_signatures INTEGER,
        total_signers INTEGER,
        deployment_tx_hash VARCHAR(100),
        deployed_at TIMESTAMP,
        legacy_multisig_wallet_id UUID,
        created_at TIMESTAMP DEFAULT now(),
        updated_at TIMESTAMP DEFAULT now(),
        -- A deployed treasury must have a real contract address, never a placeholder.
        CONSTRAINT dao_treasury_deployments_deployed_has_address
          CHECK (status <> 'deployed' OR address ~ '^0x[0-9a-fA-F]{40}$')
      );
      CREATE UNIQUE INDEX IF NOT EXISTS dao_treasury_deployments_dao_chain_uq ON dao_treasury_deployments (dao_id, chain_id);

      -- Treasuries no longer need a founder-owned wallets row.
      ALTER TABLE multisig_wallets ALTER COLUMN wallet_id DROP NOT NULL;
    `);

    // Existing multisig rows become treasuries. Placeholders and simulated addresses are
    // not deployments.
    await client.query(`
      INSERT INTO dao_treasury_deployments
        (dao_id, chain_id, address, status, control_type, required_signatures, total_signers,
         deployment_tx_hash, deployed_at, legacy_multisig_wallet_id)
      SELECT m.dao_id,
             COALESCE((SELECT n.chain_id FROM blockchain_networks n WHERE n.chain_id = m.chain_id), 42220),
             CASE WHEN m.contract_address ~ '^0x[0-9a-fA-F]{40}$' THEN m.contract_address END,
             CASE WHEN m.contract_address ~ '^0x[0-9a-fA-F]{40}$' THEN 'deployed' ELSE 'not_deployed' END,
             CASE WHEN m.contract_address ~ '^0x[0-9a-fA-F]{40}$' THEN 'onchain_multisig' ELSE 'application_approval' END,
             m.required_signatures, m.total_signers,
             CASE WHEN m.deployment_tx_hash LIKE '0xSIM%' THEN NULL ELSE m.deployment_tx_hash END,
             CASE WHEN m.contract_address ~ '^0x[0-9a-fA-F]{40}$' THEN m.deployed_at END,
             m.id
      FROM multisig_wallets m
      WHERE m.contract_address NOT LIKE 'SIM-%'
      ON CONFLICT (dao_id, chain_id) DO NOTHING;

      -- Simulated deployments never counted as contracts.
      UPDATE multisig_wallets SET is_active = false, updated_at = now() WHERE contract_address LIKE 'SIM-%';
    `);

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
