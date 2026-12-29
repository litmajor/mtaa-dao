import { ethers } from 'ethers';
import { findAssetByAddress } from './assetRegistry';
import { and, eq, isNull, lt, or, sql } from 'drizzle-orm';
import { v4 as uuidv4 } from 'uuid';
import { db } from '../db';
import {
  daoTreasuryDeployments,
  daos,
  loanFacilities,
  multisigWallets,
  vaults,
} from '../../shared/schema';
import { Logger } from '../utils/logger';
import { createWalletIfValid } from '../utils/cryptoWallet';
import { getChamaTreasuryDeployer, type DaoTypeKey } from '../../contracts/chamaTreasuryDeployer';

const logger = new Logger('treasury-deployment');

/** The contract version this backend knows how to run. Anything else is refused. */
export const SUPPORTED_TREASURY_VERSION = 2;

/** ChamaTreasury.TreasuryMode.LEDGER_ONLY. A new treasury must start here. */
export const LEDGER_ONLY_MODE = 0;
export const MAX_DEPLOY_ATTEMPTS = 3;
const LOCK_MS = 5 * 60 * 1000;
/** A submitted transaction with no receipt after this long is treated as dropped. */
const TX_DROP_AFTER_MS = 30 * 60 * 1000;

export interface ExpectedSigner {
  address: string;
  name: string;
}

export interface PostDeployConfig {
  /** The settlement asset this treasury must hold, chosen at creation and checked on the contract. */
  asset?: { symbol: string; address: string; decimals: number } | null;
  multiAssetVaultAddress?: string | null;
  loanFacility?: { initialFunding: number } | null;
  rewards?: { managerAddress: string; initialFunding: number } | null;
  timelockConfig?: {
    preset?: string;
    smallTransferMode?: string;
    smallTransferLimitWei: string;
    smallTransferLimitCusd?: number;
    smallTransferLimitKes?: number | null;
    smallTransferDelaySeconds: number;
    largeTransferDelaySeconds: number;
    pctOfTarget?: number | null;
    targetCusd?: number | null;
    fastLaneCapWei?: string;
    fastLaneBps?: number;
  } | null;
}

export interface TreasuryConfigRead {
  version: number;
  mode: number;
  signers: string[];
  requiredSignatures: number;
  smallTransferLimit?: string;
  smallTransferDelay?: number;
  largeTransferDelay?: number;
  fastLaneCap?: string;
  fastLaneBps?: number;
  stablecoin?: string;
  stablecoinDecimals?: number;
}

export type TxState =
  | { state: 'unknown' }
  | { state: 'pending' }
  | { state: 'reverted'; blockNumber: number }
  | { state: 'success'; blockNumber: number; confirmations: number };

/** Everything the job needs from the chain, so the logic can be tested without one. */
export interface TreasuryChain {
  chainId(): Promise<number>;
  getCode(address: string): Promise<string>;
  readConfig(address: string): Promise<TreasuryConfigRead>;
  /** The factory's own record of which treasury belongs to a DAO id. Null if none. */
  factoryTreasury(daoId: string): Promise<string | null>;
  txState(txHash: string): Promise<TxState>;
  deploy(
    params: {
      chamaName: string;
      daoId: string;
      signers: string[];
      signerNames: string[];
      requiredSignatures: number;
      daoType: DaoTypeKey;
      smallTransferLimit?: string;
      smallTransferDelay?: number;
      largeTransferDelay?: number;
      fastLaneCap?: string;
      fastLaneBps?: number;
    },
    onSubmitted: (txHash: string) => Promise<void>
  ): Promise<{ txHash: string }>;
}

export interface ReadBackExpectation {
  chainId: number;
  signers: string[];
  threshold: number;
  smallTransferLimit?: string;
  smallTransferDelay?: number;
  largeTransferDelay?: number;
  fastLaneCap?: string;
  fastLaneBps?: number;
  asset?: { address: string; decimals: number };
}

export interface ReadBackResult {
  ok: boolean;
  mismatches: string[];
}

const sameSet = (a: string[], b: string[]) => {
  const x = a.map((v) => v.toLowerCase()).sort();
  const y = b.map((v) => v.toLowerCase()).sort();
  return x.length === y.length && x.every((v, i) => v === y[i]);
};

/**
 * Read the contract back and compare it with what the database says it must be.
 * A treasury is never `deployed` unless every check passes.
 */
export async function verifyTreasuryReadBack(
  chain: TreasuryChain,
  address: string,
  expected: ReadBackExpectation
): Promise<ReadBackResult> {
  const mismatches: string[] = [];
  if (!ethers.isAddress(address)) {
    return { ok: false, mismatches: [`address ${address} is not a valid address`] };
  }

  const actualChain = await chain.chainId();
  if (actualChain !== expected.chainId) {
    mismatches.push(`chain id ${actualChain} does not match expected ${expected.chainId}`);
  }

  const code = await chain.getCode(address);
  if (!code || code === '0x') {
    mismatches.push('no contract code at the address');
    return { ok: false, mismatches };
  }

  const config = await chain.readConfig(address);
  if (!sameSet(config.signers, expected.signers)) {
    mismatches.push(
      `signers on chain [${config.signers.join(', ')}] do not match expected [${expected.signers.join(', ')}]`
    );
  }
  if (config.requiredSignatures !== expected.threshold) {
    mismatches.push(
      `threshold on chain ${config.requiredSignatures} does not match expected ${expected.threshold}`
    );
  }
  if (config.version !== SUPPORTED_TREASURY_VERSION) {
    mismatches.push(`contract version ${config.version} is not the supported version ${SUPPORTED_TREASURY_VERSION}`);
  }
  if (config.mode !== LEDGER_ONLY_MODE) {
    mismatches.push(`mode ${config.mode} is not LEDGER_ONLY: a new treasury must not start live`);
  }
  if (expected.asset) {
    if (!config.stablecoin || config.stablecoin.toLowerCase() !== expected.asset.address.toLowerCase()) {
      mismatches.push(`treasury asset ${config.stablecoin ?? 'unreadable'} is not the chosen asset ${expected.asset.address}`);
    } else if (config.stablecoinDecimals !== expected.asset.decimals) {
      mismatches.push(`asset decimals on chain ${config.stablecoinDecimals ?? 'unreadable'} do not match expected ${expected.asset.decimals}`);
    }
  }
  if (expected.fastLaneCap !== undefined && config.fastLaneCap !== expected.fastLaneCap) {
    mismatches.push(`fastLaneCap on chain ${config.fastLaneCap ?? 'unreadable'} does not match expected ${expected.fastLaneCap}`);
  }
  if (expected.fastLaneBps !== undefined && config.fastLaneBps !== expected.fastLaneBps) {
    mismatches.push(`fastLaneBps on chain ${config.fastLaneBps ?? 'unreadable'} does not match expected ${expected.fastLaneBps}`);
  }
  if (
    expected.smallTransferLimit !== undefined &&
    config.smallTransferLimit !== undefined &&
    config.smallTransferLimit !== expected.smallTransferLimit
  ) {
    mismatches.push(
      `smallTransferLimit on chain ${config.smallTransferLimit} does not match expected ${expected.smallTransferLimit}`
    );
  }
  if (
    expected.smallTransferDelay !== undefined &&
    config.smallTransferDelay !== undefined &&
    config.smallTransferDelay !== expected.smallTransferDelay
  ) {
    mismatches.push(
      `smallTransferDelay on chain ${config.smallTransferDelay} does not match expected ${expected.smallTransferDelay}`
    );
  }
  if (
    expected.largeTransferDelay !== undefined &&
    config.largeTransferDelay !== undefined &&
    config.largeTransferDelay !== expected.largeTransferDelay
  ) {
    mismatches.push(
      `largeTransferDelay on chain ${config.largeTransferDelay} does not match expected ${expected.largeTransferDelay}`
    );
  }
  return { ok: mismatches.length === 0, mismatches };
}

// ---------------------------------------------------------------------------
// Real chain access
// ---------------------------------------------------------------------------

const TREASURY_READ_ABI = [
  'function getSigners() view returns (address[])',
  'function requiredSignatures() view returns (uint256)',
  'function mode() view returns (uint8)',
  'function VERSION() view returns (uint256)',
  'function signerEpoch() view returns (uint256)',
  'function smallTransferLimit() view returns (uint256)',
  'function smallTransferDelay() view returns (uint256)',
  'function largeTransferDelay() view returns (uint256)',
  'function fastLaneCap() view returns (uint256)',
  'function fastLaneBps() view returns (uint256)',
  'function stablecoin() view returns (address)',
];

export function createEthersTreasuryChain(): TreasuryChain {
  let provider: ethers.JsonRpcProvider | null = null;
  const getProvider = () => {
    if (!provider) {
      const rpc = process.env.CELO_RPC_URL;
      if (!rpc) throw new Error('CELO_RPC_URL is not configured');
      provider = new ethers.JsonRpcProvider(rpc);
    }
    return provider;
  };

  return {
    async chainId() {
      return Number((await getProvider().getNetwork()).chainId);
    },
    getCode: (address) => getProvider().getCode(address),
    async readConfig(address) {
      const c = new ethers.Contract(address, TREASURY_READ_ABI, getProvider());
      const [signers, required, mode, version, smallLimit, smallDelay, largeDelay, token, fastCap, fastBps] = await Promise.all([
        c.getFunction('getSigners')(),
        c.getFunction('requiredSignatures')(),
        c.getFunction('mode')(),
        c.getFunction('VERSION')().catch(() => 0n), // v1 has no VERSION
        c.getFunction('smallTransferLimit')().catch(() => undefined),
        c.getFunction('smallTransferDelay')().catch(() => undefined),
        c.getFunction('largeTransferDelay')().catch(() => undefined),
        c.getFunction('stablecoin')().catch(() => undefined),
        c.getFunction('fastLaneCap')().catch(() => undefined),
        c.getFunction('fastLaneBps')().catch(() => undefined),
      ]);
      let stablecoinDecimals: number | undefined;
      if (token) {
        stablecoinDecimals = Number(await new ethers.Contract(token, ['function decimals() view returns (uint8)'], getProvider()).getFunction('decimals')().catch(() => NaN));
        if (!Number.isInteger(stablecoinDecimals)) stablecoinDecimals = undefined;
      }
      return {
        stablecoin: token ? ethers.getAddress(token) : undefined,
        stablecoinDecimals,
        version: Number(version),
        signers: (signers as string[]).map((s) => ethers.getAddress(s)),
        requiredSignatures: Number(required),
        mode: Number(mode),
        smallTransferLimit: smallLimit !== undefined ? BigInt(smallLimit).toString() : undefined,
        smallTransferDelay: smallDelay !== undefined ? Number(smallDelay) : undefined,
        largeTransferDelay: largeDelay !== undefined ? Number(largeDelay) : undefined,
        fastLaneCap: fastCap !== undefined ? BigInt(fastCap).toString() : undefined,
        fastLaneBps: fastBps !== undefined ? Number(fastBps) : undefined,
      };
    },
    factoryTreasury: (daoId) => getChamaTreasuryDeployer().getTreasuryAddress(daoId),
    async txState(txHash) {
      const p = getProvider();
      const receipt = await p.getTransactionReceipt(txHash);
      if (!receipt) {
        const tx = await p.getTransaction(txHash);
        return tx ? { state: 'pending' } : { state: 'unknown' };
      }
      if (receipt.status !== 1) return { state: 'reverted', blockNumber: receipt.blockNumber };
      return {
        state: 'success',
        blockNumber: receipt.blockNumber,
        confirmations: await receipt.confirmations(),
      };
    },
    async deploy(params, onSubmitted) {
      const result = await getChamaTreasuryDeployer().deployTreasury({
        ...params,
        smallTransferLimit: params.smallTransferLimit !== undefined ? BigInt(params.smallTransferLimit) : undefined,
        smallTransferDelay: params.smallTransferDelay,
        largeTransferDelay: params.largeTransferDelay,
        fastLaneCap: params.fastLaneCap !== undefined ? BigInt(params.fastLaneCap) : undefined,
        fastLaneBps: params.fastLaneBps,
        onSubmitted,
      });
      return { txHash: result.txHash };
    },
  };
}

// ---------------------------------------------------------------------------
// Job
// ---------------------------------------------------------------------------

export type DeploymentOutcome =
  | { status: 'deployed'; address: string }
  | { status: 'waiting'; reason: string }
  | { status: 'failed'; reason: string }
  | { status: 'skipped'; reason: string };

const confirmationDepth = () => Number(process.env.TREASURY_CONFIRMATIONS || 3);

async function setFailed(id: string, reason: string) {
  await db
    .update(daoTreasuryDeployments)
    .set({ status: 'failed', failureReason: reason.slice(0, 2000), lockedUntil: null, updatedAt: new Date() })
    .where(eq(daoTreasuryDeployments.id, id));
  logger.error(`Treasury deployment failed: ${reason}`);
}

async function release(id: string, reason?: string) {
  await db
    .update(daoTreasuryDeployments)
    .set({ lockedUntil: null, failureReason: reason ? reason.slice(0, 2000) : null, updatedAt: new Date() })
    .where(eq(daoTreasuryDeployments.id, id));
}

/**
 * Drive one DAO's treasury deployment as far as it can go right now.
 * Safe to call repeatedly and from several places: a lock stops concurrent runs, and the
 * factory's own record of the DAO id stops a second contract being created.
 */
export async function runDeployment(
  daoId: string,
  chain: TreasuryChain = createEthersTreasuryChain()
): Promise<DeploymentOutcome> {
  const now = new Date();
  const [row] = await db
    .update(daoTreasuryDeployments)
    .set({ lockedUntil: new Date(now.getTime() + LOCK_MS) })
    .where(
      and(
        eq(daoTreasuryDeployments.daoId, daoId),
        eq(daoTreasuryDeployments.status, 'deployment_pending'),
        or(isNull(daoTreasuryDeployments.lockedUntil), lt(daoTreasuryDeployments.lockedUntil, now))
      )
    )
    .returning();

  if (!row) {
    const [current] = await db
      .select({ status: daoTreasuryDeployments.status, address: daoTreasuryDeployments.address })
      .from(daoTreasuryDeployments)
      .where(eq(daoTreasuryDeployments.daoId, daoId))
      .limit(1);
    if (current?.status === 'deployed' && current.address) {
      return { status: 'deployed', address: current.address };
    }
    return { status: 'skipped', reason: current ? `status is ${current.status} or another run holds the lock` : 'no deployment record' };
  }

  try {
    const signers = (row.expectedSigners as ExpectedSigner[] | null) ?? [];
    const threshold = row.requiredSignatures ?? 0;
    if (signers.length === 0 || threshold < 2) {
      await setFailed(row.id, 'deployment record has no expected signers or threshold');
      return { status: 'failed', reason: 'missing expectation' };
    }
    if (threshold >= signers.length) {
      // The contract refuses this too: one lost wallet would freeze the treasury.
      await setFailed(row.id, `threshold ${threshold} needs more than ${signers.length} signers: add a signer or lower the threshold`);
      return { status: 'failed', reason: 'threshold not below signer count' };
    }
    const timelockConfig = (row.postDeployConfig as PostDeployConfig | null)?.timelockConfig ?? null;
    const expected: ReadBackExpectation = {
      chainId: row.chainId,
      signers: signers.map((s) => s.address),
      threshold,
      ...((row.postDeployConfig as PostDeployConfig | null)?.asset ? { asset: (row.postDeployConfig as PostDeployConfig).asset! } : {}),
      ...(timelockConfig ? {
        smallTransferLimit: timelockConfig.smallTransferLimitWei,
        smallTransferDelay: timelockConfig.smallTransferDelaySeconds,
        largeTransferDelay: timelockConfig.largeTransferDelaySeconds,
        fastLaneCap: timelockConfig.fastLaneCapWei,
        fastLaneBps: timelockConfig.fastLaneBps,
      } : {}),
    };

    // The chain is authoritative for whether a treasury already exists for this DAO.
    let address = await chain.factoryTreasury(daoId);
    let txHash = row.deploymentTxHash;

    if (!address && txHash) {
      const state = await chain.txState(txHash);
      if (state.state === 'pending') {
        await release(row.id, 'deployment transaction not yet mined');
        return { status: 'waiting', reason: 'transaction pending' };
      }
      if (state.state === 'unknown') {
        const age = now.getTime() - (row.updatedAt ? new Date(row.updatedAt).getTime() : 0);
        if (age < TX_DROP_AFTER_MS) {
          await release(row.id, 'deployment transaction not visible yet');
          return { status: 'waiting', reason: 'transaction not visible yet' };
        }
      }
      // reverted, dropped, or successful but unregistered: no treasury exists, so a new
      // attempt cannot create a duplicate.
    }

    if (!address) {
      if (row.attempts >= MAX_DEPLOY_ATTEMPTS) {
        await setFailed(row.id, `gave up after ${row.attempts} deployment attempts`);
        return { status: 'failed', reason: 'attempts exhausted' };
      }
      const [dao] = await db.select({ name: daos.name, daoType: daos.daoType }).from(daos).where(eq(daos.id, daoId)).limit(1);
      if (!dao) {
        await setFailed(row.id, 'DAO row not found');
        return { status: 'failed', reason: 'DAO not found' };
      }
      await db
        .update(daoTreasuryDeployments)
        .set({ attempts: sql`${daoTreasuryDeployments.attempts} + 1` })
        .where(eq(daoTreasuryDeployments.id, row.id));
      try {
        const result = await chain.deploy(
          {
            chamaName: dao.name,
            daoId,
            signers: signers.map((s) => s.address),
            signerNames: signers.map((s) => s.name),
            requiredSignatures: threshold,
            daoType: dao.daoType as DaoTypeKey,
            ...(timelockConfig ? {
              smallTransferLimit: timelockConfig.smallTransferLimitWei,
              smallTransferDelay: timelockConfig.smallTransferDelaySeconds,
              largeTransferDelay: timelockConfig.largeTransferDelaySeconds,
              fastLaneCap: timelockConfig.fastLaneCapWei,
              fastLaneBps: timelockConfig.fastLaneBps,
            } : {}),
          },
          async (submittedHash) => {
            // Stored before waiting, so a crash after this point can be recovered.
            txHash = submittedHash;
            await db
              .update(daoTreasuryDeployments)
              .set({ deploymentTxHash: submittedHash, updatedAt: new Date() })
              .where(eq(daoTreasuryDeployments.id, row.id));
          }
        );
        txHash = result.txHash || txHash;
      } catch (err: any) {
        await release(row.id, `deployment attempt failed: ${String(err?.message || err)}`);
        logger.error(`Treasury deploy attempt failed for DAO ${daoId}`, { error: String(err?.message || err) });
        return { status: 'waiting', reason: 'deployment attempt failed; will retry' };
      }
      address = await chain.factoryTreasury(daoId);
      if (!address) {
        await release(row.id, 'transaction sent but the factory has no treasury for this DAO yet');
        return { status: 'waiting', reason: 'factory has no treasury yet' };
      }
    }

    // Finality: do not treat a fresh block as final.
    let deploymentBlock: number | null = null;
    if (txHash) {
      const state = await chain.txState(txHash);
      if (state.state === 'success') {
        deploymentBlock = state.blockNumber;
        if (state.confirmations < confirmationDepth()) {
          await release(row.id, `waiting for ${confirmationDepth()} confirmations (have ${state.confirmations})`);
          return { status: 'waiting', reason: 'not enough confirmations' };
        }
      }
    }

    const check = await verifyTreasuryReadBack(chain, address, expected);
    if (!check.ok) {
      await setFailed(row.id, `read-back mismatch for ${address}: ${check.mismatches.join('; ')}`);
      return { status: 'failed', reason: check.mismatches.join('; ') };
    }

    const checksummed = ethers.getAddress(address);
    await db.transaction(async (tx) => {
      await tx
        .update(daoTreasuryDeployments)
        .set({
          status: 'deployed',
          controlType: 'onchain_multisig',
          address: checksummed,
          deploymentTxHash: txHash ?? null,
          deploymentBlock,
          verifiedAt: new Date(),
          deployedAt: new Date(),
          failureReason: null,
          lockedUntil: null,
          updatedAt: new Date(),
        })
        .where(eq(daoTreasuryDeployments.id, row.id));
      await tx.update(daos).set({ chamaTreasuryAddress: checksummed, updatedAt: new Date() }).where(eq(daos.id, daoId));
      if (row.legacyMultisigWalletId) {
        await tx
          .update(multisigWallets)
          .set({ contractAddress: checksummed, deploymentTxHash: txHash ?? null, updatedAt: new Date() } as any)
          .where(eq(multisigWallets.id, row.legacyMultisigWalletId));
      }
      await tx
        .update(vaults)
        .set({ address: checksummed, updatedAt: new Date() } as any)
        .where(and(eq(vaults.daoId, daoId), eq(vaults.vaultType, 'dao_treasury'), isNull(vaults.address)));
    });
    logger.info(`Treasury ${checksummed} verified and recorded for DAO ${daoId}`);

    await runPostDeploy(daoId, checksummed).catch((err) =>
      logger.warn('Post-deploy actions failed', { error: String(err?.message || err) })
    );
    return { status: 'deployed', address: checksummed };
  } catch (err: any) {
    await release(row.id, `unexpected error: ${String(err?.message || err)}`).catch(() => undefined);
    logger.error(`Treasury deployment run errored for DAO ${daoId}`, { error: String(err?.message || err) });
    return { status: 'waiting', reason: 'unexpected error; will retry' };
  }
}

/** Retry every pending deployment: call at boot and on a timer. */
export async function recoverPendingDeployments(chain?: TreasuryChain): Promise<DeploymentOutcome[]> {
  const pending = await db
    .select({ daoId: daoTreasuryDeployments.daoId })
    .from(daoTreasuryDeployments)
    .where(eq(daoTreasuryDeployments.status, 'deployment_pending'));
  const outcomes: DeploymentOutcome[] = [];
  for (const { daoId } of pending) {
    outcomes.push(await runDeployment(daoId, chain));
  }
  return outcomes;
}

// ---------------------------------------------------------------------------
// Post-deploy actions. They run once, after the treasury is verified.
// ---------------------------------------------------------------------------

async function runPostDeploy(daoId: string, treasuryAddress: string): Promise<void> {
  // At most once: claim the marker before doing anything on chain.
  const [claimed] = await db
    .update(daoTreasuryDeployments)
    .set({ postDeployStartedAt: new Date() })
    .where(and(eq(daoTreasuryDeployments.daoId, daoId), isNull(daoTreasuryDeployments.postDeployStartedAt)))
    .returning();
  if (!claimed) return;
  const config = (claimed.postDeployConfig as PostDeployConfig | null) ?? {};
  const [dao] = await db.select({ name: daos.name }).from(daos).where(eq(daos.id, daoId)).limit(1);

  const rpcUrl = process.env.CELO_RPC_URL || process.env.RPC_URL;
  const pk = process.env.PLATFORM_PRIVATE_KEY;

  if (config.multiAssetVaultAddress) {
    try {
      if (!rpcUrl || !pk) throw new Error('Missing PLATFORM_PRIVATE_KEY or RPC URL for role grants');
      const provider = new ethers.JsonRpcProvider(rpcUrl);
      const wallet = createWalletIfValid(pk, provider);
      if (!wallet) throw new Error('Invalid PLATFORM_PRIVATE_KEY; cannot perform on-chain role grants');
      const vaultContract = new ethers.Contract(
        config.multiAssetVaultAddress,
        ['function hasRole(bytes32 role, address account) view returns (bool)', 'function grantRole(bytes32 role, address account)'],
        wallet
      );
      const grant = async (roleName: string): Promise<string | null> => {
        const role = ethers.keccak256(ethers.toUtf8Bytes(roleName));
        try {
          if (await vaultContract.hasRole(role, treasuryAddress)) return null;
          const tx = await vaultContract.grantRole(role, treasuryAddress);
          const receipt = await tx.wait();
          return (receipt.hash ?? receipt.transactionHash) as string;
        } catch (err: any) {
          logger.warn(`Could not grant ${roleName} on ${config.multiAssetVaultAddress}`, { error: String(err?.message || err) });
          return null;
        }
      };
      const managerTx = await grant('MANAGER_ROLE');
      const rebalancerTx = await grant('REBALANCER_ROLE');
      if (managerTx || rebalancerTx) {
        await db
          .update(vaults)
          .set({ managerRoleGrantTx: managerTx, rebalancerRoleGrantTx: rebalancerTx } as any)
          .where(and(eq(vaults.daoId, daoId), eq(vaults.vaultType, 'dao_treasury')));
      }
    } catch (err: any) {
      logger.warn('Role grant flow skipped or failed', { error: String(err?.message || err) });
    }
  }

  const stablecoinAddr = process.env.STABLECOIN_ADDRESS || null;
  // Funding amounts are in the asset's own units. If the asset is unknown, skip rather than guess 18 decimals.
  const fundingDecimals = config.asset?.decimals ?? (stablecoinAddr ? findAssetByAddress(stablecoinAddr)?.decimals : undefined) ?? null;
  if (config.loanFacility && fundingDecimals === null) {
    logger.warn('Cannot fund the LoanFacility: the treasury asset and its decimals are unknown');
  }
  if (config.loanFacility && fundingDecimals !== null) {
    if (!stablecoinAddr) {
      logger.warn('STABLECOIN_ADDRESS not configured; skipping LoanFacility deploy');
    } else {
      try {
        const fundingAtomic = ethers.parseUnits(String(config.loanFacility.initialFunding), fundingDecimals);
        const result = await getChamaTreasuryDeployer().deployLoanFacility({
          chamaName: dao?.name ?? daoId,
          daoId,
          stablecoin: stablecoinAddr,
          elderCouncil: treasuryAddress,
          initialFunding: fundingAtomic,
        });
        await db.insert(loanFacilities).values({
          id: uuidv4(),
          daoId,
          address: result.loanFacilityAddress,
          stablecoin: stablecoinAddr,
          elderCouncil: treasuryAddress,
          fundedAmount: String(config.loanFacility.initialFunding),
          metadata: {},
          createdAt: new Date(),
          updatedAt: new Date(),
        } as any);
        logger.info(`LoanFacility deployed: ${result.loanFacilityAddress}`);
      } catch (err: any) {
        logger.error('LoanFacility deployment failed', { error: String(err?.message || err) });
      }
    }
  }

  if (config.rewards && config.rewards.initialFunding > 0) {
    try {
      if (fundingDecimals === null) throw new Error('Treasury asset decimals are unknown; not guessing 18');
      if (!rpcUrl || !pk) throw new Error('Missing PLATFORM_PRIVATE_KEY or RPC URL');
      const provider = new ethers.JsonRpcProvider(rpcUrl);
      const wallet = createWalletIfValid(pk, provider);
      if (!wallet) throw new Error('Invalid PLATFORM_PRIVATE_KEY; cannot perform on-chain reward pull');
      const contract = new ethers.Contract(
        config.rewards.managerAddress,
        ['function pullRewardsFrom(address from, uint256 amount) external'],
        wallet
      );
      const tx = await contract.pullRewardsFrom(treasuryAddress, ethers.parseUnits(String(config.rewards.initialFunding), fundingDecimals));
      await tx.wait();
      logger.info('pullRewardsFrom executed');
    } catch (err: any) {
      logger.warn('Could not pull rewards automatically; call pullRewardsFrom manually', { error: String(err?.message || err) });
    }
  }
}
