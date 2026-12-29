import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import dotenv from 'dotenv';
import { ethers } from 'ethers';
import { Pool, type PoolClient } from 'pg';
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { verifyOnChainVaultDeployment } from '../services/vault/vault-deployment-verifier';
import {
  indexSavingsVaultEvents,
  type IndexerStore,
  type StoredVaultEventRecord,
} from '../services/vault/savings-vault-indexer';
import {
  reconcileSavingsVault,
  type ReconcileDataSource,
} from '../services/vault/savings-vault-reconciliation';
import {
  indexMaonoVaultEvents,
  reconcileMaonoVault,
} from '../services/vault/maono-vault-reconciliation';

const RPC_URL = process.env.E2E_HARDHAT_RPC_URL || 'http://127.0.0.1:8545';
const SCHEMA = 'vault_it_test';

function loadArtifact(contractRelPath: string, contractName: string) {
  const artifactPath = path.resolve(
    process.cwd(),
    'artifacts/contracts',
    contractRelPath,
    `${contractName}.json`,
  );
  return JSON.parse(fs.readFileSync(artifactPath, 'utf8'));
}

function makePgStore(client: PoolClient): IndexerStore {
  return {
    async getCursor(contractAddress: string): Promise<number> {
      const res = await client.query(
        `SELECT last_processed_block FROM ${SCHEMA}.treasury_event_cursors WHERE contract_address = $1 LIMIT 1`,
        [contractAddress.toLowerCase()],
      );
      return res.rows[0] ? Number(res.rows[0].last_processed_block) : -1;
    },

    async setCursor(contractAddress: string, lastProcessedBlock: number): Promise<void> {
      await client.query(
        `INSERT INTO ${SCHEMA}.treasury_event_cursors (contract_address, last_processed_block, updated_at)
         VALUES ($1, $2, NOW())
         ON CONFLICT (contract_address) DO UPDATE
         SET last_processed_block = GREATEST(${SCHEMA}.treasury_event_cursors.last_processed_block, EXCLUDED.last_processed_block),
             updated_at = NOW()`,
        [contractAddress.toLowerCase(), lastProcessedBlock],
      );
    },

    async findByEventKey(eventKey: string): Promise<StoredVaultEventRecord | null> {
      const res = await client.query(
        `SELECT id, event_key, transaction_hash, status, block_number, block_hash
         FROM ${SCHEMA}.vault_transactions WHERE event_key = $1 LIMIT 1`,
        [eventKey],
      );
      const r = res.rows[0];
      return r
        ? {
            id: r.id,
            eventKey: r.event_key,
            transactionHash: r.transaction_hash,
            status: r.status,
            blockNumber: r.block_number !== null ? Number(r.block_number) : null,
            blockHash: r.block_hash,
          }
        : null;
    },

    async getIndexedEventsInRange(
      vaultId: string,
      chainId: number,
      fromBlock: number,
      toBlock: number,
    ): Promise<StoredVaultEventRecord[]> {
      const res = await client.query(
        `SELECT id, event_key, transaction_hash, status, block_number, block_hash
         FROM ${SCHEMA}.vault_transactions
         WHERE vault_id = $1 AND chain_id = $2 AND block_number >= $3 AND block_number <= $4
           AND status IN ('pending_confirmation', 'completed')`,
        [vaultId, chainId, fromBlock, toBlock],
      );
      return res.rows.map((r) => ({
        id: r.id,
        eventKey: r.event_key,
        transactionHash: r.transaction_hash,
        status: r.status,
        blockNumber: r.block_number !== null ? Number(r.block_number) : null,
        blockHash: r.block_hash,
      }));
    },

    async getPendingConfirmationEvents(
      vaultId: string,
      chainId: number,
    ): Promise<StoredVaultEventRecord[]> {
      const res = await client.query(
        `SELECT id, event_key, transaction_hash, status, block_number, block_hash
         FROM ${SCHEMA}.vault_transactions
         WHERE vault_id = $1 AND chain_id = $2 AND status = 'pending_confirmation'`,
        [vaultId, chainId],
      );
      return res.rows.map((r) => ({
        id: r.id,
        eventKey: r.event_key,
        transactionHash: r.transaction_hash,
        status: r.status,
        blockNumber: r.block_number !== null ? Number(r.block_number) : null,
        blockHash: r.block_hash,
      }));
    },

    async insertTransaction(row: any): Promise<boolean> {
      const res = await client.query(
        `INSERT INTO ${SCHEMA}.vault_transactions (
          vault_id, user_id, transaction_type, token_symbol, amount, value_usd,
          transaction_hash, chain_id, block_number, block_hash, log_index, event_key,
          shares_minted, shares_burned, status, provider, from_address, timestamp, metadata
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
        ON CONFLICT (event_key) WHERE event_key IS NOT NULL DO NOTHING
        RETURNING id`,
        [
          row.vaultId,
          row.userId,
          row.transactionType,
          row.tokenSymbol,
          row.amount,
          row.valueUSD ?? '0',
          row.transactionHash,
          row.chainId,
          row.blockNumber,
          row.blockHash,
          row.logIndex,
          row.eventKey,
          row.sharesMinted ?? null,
          row.sharesBurned ?? null,
          row.status,
          row.provider,
          row.fromAddress,
          row.timestamp,
          JSON.stringify(row.metadata ?? {}),
        ],
      );
      return res.rows.length > 0;
    },

    async markConfirmed(eventKey: string, blockNumber: number, blockHash: string | null): Promise<boolean> {
      const res = await client.query(
        `UPDATE ${SCHEMA}.vault_transactions
         SET status = 'completed', block_number = $2, block_hash = COALESCE($3, block_hash), updated_at = NOW()
         WHERE event_key = $1 AND status = 'pending_confirmation'
         RETURNING id`,
        [eventKey, blockNumber, blockHash],
      );
      return res.rows.length > 0;
    },

    async markOrphaned(eventKey: string, reason: string): Promise<boolean> {
      const res = await client.query(
        `UPDATE ${SCHEMA}.vault_transactions
         SET status = 'orphaned',
             metadata = COALESCE(metadata, '{}'::jsonb) || $2::jsonb,
             updated_at = NOW()
         WHERE event_key = $1 AND status <> 'orphaned'
         RETURNING id`,
        [eventKey, JSON.stringify({ orphanReason: reason })],
      );
      return res.rows.length > 0;
    },
  };
}

function makeReconcileStore(client: PoolClient): ReconcileDataSource {
  return {
    async getCursor(contractAddress: string) {
      const res = await client.query(
        `SELECT last_processed_block, updated_at FROM ${SCHEMA}.treasury_event_cursors WHERE contract_address = $1 LIMIT 1`,
        [contractAddress.toLowerCase()],
      );
      const r = res.rows[0];
      return r
        ? {
            lastProcessedBlock: Number(r.last_processed_block),
            updatedAt: new Date(r.updated_at),
          }
        : null;
    },

    async getVaultTransactions(vaultId: string) {
      const res = await client.query(
        `SELECT id, vault_id, user_id, transaction_type, token_symbol, amount, status, transaction_hash, shares_minted, shares_burned
         FROM ${SCHEMA}.vault_transactions WHERE vault_id = $1`,
        [vaultId],
      );
      return res.rows.map((r) => ({
        id: r.id,
        vaultId: r.vault_id,
        userId: r.user_id,
        transactionType: r.transaction_type,
        tokenSymbol: r.token_symbol,
        amount: String(r.amount),
        status: r.status,
        transactionHash: r.transaction_hash,
        sharesMinted: r.shares_minted !== null && r.shares_minted !== undefined ? String(r.shares_minted) : null,
        sharesBurned: r.shares_burned !== null && r.shares_burned !== undefined ? String(r.shares_burned) : null,
      })) as any[];
    },
  };
}

describe('Step 3.2.2 Real PostgreSQL + Local EVM Integration', () => {
  let pool: Pool;
  let pgClient: PoolClient;
  let provider: ethers.JsonRpcProvider;
  let infraAvailable = false;

  beforeAll(async () => {
    dotenv.config({ override: true });
    if (!process.env.DATABASE_URL) {
      throw new Error('DATABASE_URL not configured');
    }
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
    pgClient = await pool.connect();

    // Isolated schema for integration testing without polluting public tables
    await pgClient.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await pgClient.query(`CREATE SCHEMA ${SCHEMA}`);
    await pgClient.query(`SET search_path TO ${SCHEMA}`);

    await pgClient.query(`CREATE TABLE ${SCHEMA}.users (id varchar PRIMARY KEY)`);
    await pgClient.query(
      `CREATE TABLE ${SCHEMA}.vaults (id uuid PRIMARY KEY, currency varchar, balance decimal(18,8) DEFAULT 0, address varchar)`,
    );
    await pgClient.query(
      `CREATE TABLE ${SCHEMA}.vault_transactions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        vault_id uuid NOT NULL REFERENCES ${SCHEMA}.vaults(id),
        user_id varchar NOT NULL REFERENCES ${SCHEMA}.users(id),
        transaction_type varchar NOT NULL,
        token_symbol varchar NOT NULL,
        amount decimal(18,8) NOT NULL,
        value_usd decimal(18,8) DEFAULT 0,
        transaction_hash varchar,
        block_number integer,
        gas_used decimal(18,8),
        gas_fee decimal(18,8),
        status varchar DEFAULT 'completed',
        strategy_id varchar,
        shares_minted decimal(18,8),
        shares_burned decimal(18,8),
        metadata jsonb,
        created_at timestamp DEFAULT now(),
        updated_at timestamp DEFAULT now(),
        provider varchar DEFAULT 'unknown',
        from_address varchar,
        timestamp timestamp DEFAULT now()
      )`,
    );
    await pgClient.query(
      `CREATE TABLE ${SCHEMA}.treasury_event_cursors (
        contract_address varchar(42) PRIMARY KEY,
        last_processed_block bigint NOT NULL DEFAULT -1,
        updated_at timestamptz NOT NULL DEFAULT now()
      )`,
    );

    const m1 = fs.readFileSync(
      path.resolve(process.cwd(), 'migrations/20261228_savings_vault_event_indexing.sql'),
      'utf8',
    );
    const m2 = fs.readFileSync(
      path.resolve(process.cwd(), 'migrations/20261228_savings_vault_reorg_safety.sql'),
      'utf8',
    );
    await pgClient.query(m1);
    await pgClient.query(m2);

    provider = new ethers.JsonRpcProvider(RPC_URL, undefined, { cacheTimeout: -1 });
    await provider.getBlockNumber();
    infraAvailable = true;
  }, 30000);

  afterAll(async () => {
    if (pgClient) {
      await pgClient.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`).catch(() => {});
      pgClient.release();
    }
    if (pool) {
      await pool.end();
    }
  });

  it('executes real deployment verification, deposit/withdrawal indexing, confirmation promotion, duplicate replay, and PG+EVM reconciliation', async () => {
    expect(infraAvailable).toBe(true);
    const pgStore = makePgStore(pgClient);

    // Verify migrations created expected columns and unique event_key index
    const idxCheck = await pgClient.query(
      `SELECT indexname FROM pg_indexes WHERE schemaname = $1 AND tablename = 'vault_transactions'`,
      [SCHEMA],
    );
    expect(idxCheck.rows.map((r) => r.indexname)).toContain('vault_tx_event_key_idx');

    const network = await provider.getNetwork();
    const chainId = Number(network.chainId);

    const deployer = await provider.getSigner(0);
    const userWallet = await provider.getSigner(1);
    const deployerAddr = await deployer.getAddress();
    const userAddr = await userWallet.getAddress();

    // 1. Deploy MTAAToken, SavingsVault impl, and SavingsVaultFactory on live local EVM
    const tokenArt = loadArtifact('MtaaToken.sol', 'MTAAToken');
    const vaultArt = loadArtifact('SavingsVault.sol', 'SavingsVault');
    const factoryArt = loadArtifact('SavingsVaultFactory.sol', 'SavingsVaultFactory');

    const tokenFactory = new ethers.ContractFactory(tokenArt.abi, tokenArt.bytecode, deployer);
    const token = await tokenFactory.deploy(deployerAddr, deployerAddr, deployerAddr, deployerAddr);
    await token.waitForDeployment();
    const tokenAddr = await token.getAddress();

    const implFactory = new ethers.ContractFactory(vaultArt.abi, vaultArt.bytecode, deployer);
    const impl = await implFactory.deploy();
    await impl.waitForDeployment();

    const factoryFactory = new ethers.ContractFactory(factoryArt.abi, factoryArt.bytecode, deployer);
    const factory = await factoryFactory.deploy(await impl.getAddress(), [tokenAddr], [chainId]);
    await factory.waitForDeployment();
    const factoryAddr = await factory.getAddress();

    await (await (token as any).transfer(userAddr, ethers.parseUnits('1000', 18))).wait();

    // 2. User deploys SavingsVault clone via factory
    const vaultId = randomUUID();
    const userId = `user-${vaultId}`;
    const deploymentRef = ethers.keccak256(ethers.toUtf8Bytes(vaultId));
    await pgClient.query(`INSERT INTO ${SCHEMA}.users (id) VALUES ($1)`, [userId]);
    await pgClient.query(
      `INSERT INTO ${SCHEMA}.vaults (id, currency, balance, address) VALUES ($1, 'cUSD', '0', NULL)`,
      [vaultId],
    );

    const deployTx = await (factory.connect(userWallet) as any).deploySavingsVault(
      deploymentRef,
      tokenAddr,
      'Real E2E Savings',
      0, // FLEXIBLE
      0,
      0,
      true,
      0,
      0,
      0,
    );
    const deployReceipt = await deployTx.wait();
    const vaultAddr: string = await (factory as any).deploymentByRef(deploymentRef);

    // 3. Independently verify deployment against live EVM provider
    const verified = await verifyOnChainVaultDeployment(
      {
        vaultId,
        vaultType: 'savings',
        contractAddress: vaultAddr,
        deploymentTxHash: deployReceipt.hash,
        expectedOwnerWallet: userAddr,
        expectedChainId: chainId,
        expectedFactoryAddress: factoryAddr,
        expectedAssetAddress: tokenAddr,
        expectedDeploymentRef: deploymentRef,
      },
      provider,
    );
    expect(verified.verified).toBe(true);
    expect(verified.onChainOwner.toLowerCase()).toBe(userAddr.toLowerCase());

    await pgClient.query(`UPDATE ${SCHEMA}.vaults SET address = $1 WHERE id = $2`, [
      vaultAddr,
      vaultId,
    ]);

    // 4. Real deposit (100) + withdrawal (35) on-chain
    const vaultContract = new ethers.Contract(vaultAddr, vaultArt.abi, userWallet);
    await (await (token.connect(userWallet) as any).approve(vaultAddr, ethers.MaxUint256)).wait();
    await (await vaultContract.deposit(ethers.parseUnits('100', 18))).wait();
    await (await vaultContract.withdraw(ethers.parseUnits('35', 18), userAddr)).wait();

    // 5. Index with confirmations=2 -> latest withdrawal is pending_confirmation
    const idx1 = await indexSavingsVaultEvents(
      {
        vaultId,
        userId,
        contractAddress: vaultAddr,
        chainId,
        tokenSymbol: 'cUSD',
        tokenDecimals: 18,
        tokenAddress: tokenAddr,
        confirmations: 2,
      },
      { provider, store: pgStore },
    );
    expect(idx1.newlyInserted).toBe(2);
    expect(idx1.pendingConfirmation).toBeGreaterThanOrEqual(1);

    // 6. Mine 2 blocks on local EVM and re-index -> promotes pending_confirmation to completed
    await provider.send('evm_mine', []);
    await provider.send('evm_mine', []);

    const idx2 = await indexSavingsVaultEvents(
      {
        vaultId,
        userId,
        contractAddress: vaultAddr,
        chainId,
        tokenSymbol: 'cUSD',
        tokenDecimals: 18,
        tokenAddress: tokenAddr,
        confirmations: 2,
      },
      { provider, store: pgStore },
    );
    expect(idx2.promotedToCompleted).toBeGreaterThanOrEqual(1);
    expect(idx2.newlyInserted).toBe(0);

    // 7. Duplicate/restart poll changes nothing
    const idx3 = await indexSavingsVaultEvents(
      {
        vaultId,
        userId,
        contractAddress: vaultAddr,
        chainId,
        tokenSymbol: 'cUSD',
        tokenDecimals: 18,
        tokenAddress: tokenAddr,
        confirmations: 2,
      },
      { provider, store: pgStore },
    );
    expect(idx3.newlyInserted).toBe(0);
    expect(idx3.promotedToCompleted).toBe(0);

    // 8. Reconcile real PG ledger against real EVM contract & ERC20 balance
    await pgClient.query(`UPDATE ${SCHEMA}.vaults SET balance = '65' WHERE id = $1`, [vaultId]);
    const report = await reconcileSavingsVault(
      {
        vaultId,
        contractAddress: vaultAddr,
        chainId,
        currency: 'cUSD',
        decimals: 18,
        expectedAssetAddress: tokenAddr,
        databaseBalance: '65',
        confirmations: 2,
      },
      { provider, store: makeReconcileStore(pgClient) },
    );

    expect(report.freshnessState).toBe('verified');
    expect(report.discrepancies).toHaveLength(0);
    expect(report.accounting.totalPrincipalDeposited).toBe('100.0');
    expect(report.accounting.totalPrincipalWithdrawn).toBe('35.0');
    expect(report.accounting.activePrincipal).toBe('65.0');
    expect(report.accounting.currentNav).toBe('65.0');
    expect(report.accounting.realizedYield).toBe('0');
  }, 60000);

  it('executes real MaonoVaultFactory deployment, ERC-4626 deposit/redeem, event indexing, and PG+EVM reconciliation', async () => {
    expect(infraAvailable).toBe(true);
    const pgStore = makePgStore(pgClient);
    const reconcileStore = makeReconcileStore(pgClient);
    const network = await provider.getNetwork();
    const chainId = Number(network.chainId);

    const deployer = await provider.getSigner(0);
    const userWallet = await provider.getSigner(2);
    const deployerAddr = await deployer.getAddress();
    const userAddr = await userWallet.getAddress();

    const mtaaArt = loadArtifact('MtaaToken.sol', 'MTAAToken');
    const assetArt = loadArtifact('test/SavingsVaultTestTokens.sol', 'NonStandardDecimalsTestToken');
    const oracleArt = loadArtifact('test/MaonoVaultTestHelpers.sol', 'TestPriceOracle');
    const gwArt = loadArtifact('test/MaonoVaultTestHelpers.sol', 'TestSpawnGateway');
    const maonoArt = loadArtifact('MaonoVault.sol', 'MaonoVault');
    const mFactoryArt = loadArtifact('MaonoVaultFactory.sol', 'MaonoVaultFactory');

    const mtaa = await new ethers.ContractFactory(mtaaArt.abi, mtaaArt.bytecode, deployer).deploy(
      deployerAddr,
      deployerAddr,
      deployerAddr,
      deployerAddr,
    );
    await mtaa.waitForDeployment();
    const asset = await new ethers.ContractFactory(assetArt.abi, assetArt.bytecode, deployer).deploy(
      deployerAddr,
      18,
    );
    await asset.waitForDeployment();
    const oracle = await new ethers.ContractFactory(oracleArt.abi, oracleArt.bytecode, deployer).deploy();
    await oracle.waitForDeployment();
    const gw = await new ethers.ContractFactory(gwArt.abi, gwArt.bytecode, deployer).deploy();
    await gw.waitForDeployment();
    const impl = await new ethers.ContractFactory(maonoArt.abi, maonoArt.bytecode, deployer).deploy();
    await impl.waitForDeployment();

    const mFactory = await new ethers.ContractFactory(
      mFactoryArt.abi,
      mFactoryArt.bytecode,
      deployer,
    ).deploy(
      await impl.getAddress(),
      deployerAddr,
      await mtaa.getAddress(),
      await oracle.getAddress(),
      [await asset.getAddress()],
    );
    await mFactory.waitForDeployment();
    await (await (mFactory as any).setSpawnGateway(await gw.getAddress())).wait();

    await (await (asset as any).transfer(userAddr, ethers.parseUnits('500', 18))).wait();

    const vaultId = randomUUID();
    const userId = `user-${vaultId}`;
    await pgClient.query(`INSERT INTO ${SCHEMA}.users (id) VALUES ($1)`, [userId]);
    await pgClient.query(
      `INSERT INTO ${SCHEMA}.vaults (id, currency, balance, address) VALUES ($1, 'cUSD', '0', NULL)`,
      [vaultId],
    );

    const tx = await (mFactory.connect(userWallet) as any).deployVault(
      await asset.getAddress(),
      'Maono Yield E2E',
      'mvUSD',
      3,
    );
    const receipt = await tx.wait();
    const userVaults: string[] = await (mFactory as any).getUserVaults(userAddr);
    const maonoAddr = userVaults[0];

    const verified = await verifyOnChainVaultDeployment(
      {
        vaultId,
        vaultType: 'yield',
        contractAddress: maonoAddr,
        deploymentTxHash: receipt.hash,
        expectedOwnerWallet: userAddr,
        expectedChainId: chainId,
        expectedFactoryAddress: await mFactory.getAddress(),
        expectedAssetAddress: await asset.getAddress(),
      },
      provider,
    );
    expect(verified.verified).toBe(true);

    const mv = new ethers.Contract(maonoAddr, maonoArt.abi, userWallet);
    await (await (asset.connect(userWallet) as any).approve(maonoAddr, ethers.MaxUint256)).wait();
    await (await mv.deposit(ethers.parseUnits('200', 18), userAddr)).wait();
    const shares = (await mv.balanceOf(userAddr)) as bigint;
    await (await mv.redeem(shares / 2n, userAddr, userAddr)).wait();

    await provider.send('evm_mine', []);
    await provider.send('evm_mine', []);

    const idx = await indexMaonoVaultEvents(
      {
        vaultId,
        userId,
        contractAddress: maonoAddr,
        chainId,
        tokenSymbol: 'cUSD',
        assetDecimals: 18,
        confirmations: 2,
      },
      { provider, store: pgStore },
    );
    expect(idx.newlyInserted).toBe(2);

    const rep = await reconcileMaonoVault(
      {
        vaultId,
        contractAddress: maonoAddr,
        chainId,
        currency: 'cUSD',
        assetDecimals: 18,
        ownerWalletAddress: userAddr,
        confirmations: 2,
      },
      {
        provider,
        getVaultTransactions: reconcileStore.getVaultTransactions,
        getCursor: reconcileStore.getCursor,
      },
    );
    expect(rep.discrepancies).toEqual([]);
    expect(rep.freshnessState).toBe('verified');
    expect(parseFloat(rep.accounting.depositedCapital)).toBe(200);
    expect(parseFloat(rep.accounting.withdrawnCapital)).toBe(100);
    expect(parseFloat(rep.accounting.currentNav)).toBe(100);
    expect(rep.accounting.realizedYield).toBe('0');
  }, 60000);
});
