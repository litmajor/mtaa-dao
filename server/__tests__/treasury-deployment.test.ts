import { describe, expect, test } from 'vitest';
import { ethers } from 'ethers';
import { v4 as uuidv4 } from 'uuid';
import { eq } from 'drizzle-orm';
import { db } from '../db';
import { daos, daoTreasuryDeployments, multisigWallets, users, vaults } from '../../shared/schema';
import {
  recoverPendingDeployments,
  runDeployment,
  verifyTreasuryReadBack,
  type TreasuryChain,
  type TxState,
} from '../services/treasuryDeploymentService';

const A = '0x1111111111111111111111111111111111111111';
const B = '0x2222222222222222222222222222222222222222';
const C = '0x3333333333333333333333333333333333333333';
const TREASURY = '0x9999999999999999999999999999999999999999';
const CHAIN_ID = 42220;
// contract_address is unique, so each DAO gets its own fake treasury address.
const treasuryFor = (daoId: string) => ethers.getAddress(`0x${daoId.replace(/-/g, '')}00000000`);

interface FakeState {
  registered: Record<string, string>;
  config: { version: number; mode: number; signers: string[]; requiredSignatures: number };
  code: string;
  chainId: number;
  tx: TxState;
  deployCalls: number;
  deployedFor: string[];
  failDeploy: boolean;
  crashAfterSubmit: boolean;
}

function fakeChain(over: Partial<FakeState> = {}) {
  const state: FakeState = {
    registered: {},
    config: { version: 2, mode: 0, signers: [A, B, C], requiredSignatures: 2 },
    code: '0x6080',
    chainId: CHAIN_ID,
    tx: { state: 'success', blockNumber: 100, confirmations: 10 },
    deployCalls: 0,
    deployedFor: [],
    failDeploy: false,
    crashAfterSubmit: false,
    ...over,
  };
  const chain: TreasuryChain = {
    chainId: async () => state.chainId,
    getCode: async () => state.code,
    readConfig: async () => state.config,
    factoryTreasury: async (daoId) => state.registered[daoId] ?? null,
    txState: async () => state.tx,
    deploy: async (params, onSubmitted) => {
      state.deployCalls++;
      state.deployedFor.push(params.daoId);
      if (state.failDeploy) throw new Error('rpc down');
      await onSubmitted('0xabc');
      if (state.crashAfterSubmit) throw new Error('process crashed after submit');
      state.registered[params.daoId] = treasuryFor(params.daoId);
      return { txHash: '0xabc' };
    },
  };
  return { chain, state };
}

async function seedDao(opts: { threshold?: number; signers?: string[] } = {}) {
  const founder = uuidv4();
  await db.insert(users).values({ id: founder, username: `u-${founder}`, password: 'x' } as any);
  const daoId = uuidv4();
  await db.insert(daos).values({
    id: daoId, name: `dao-${daoId}`, description: '', creatorId: founder, founderId: founder, daoType: 'savings',
    access: 'public', memberCount: 3, status: 'active',
  } as any);
  const [ms] = await db.insert(multisigWallets).values({
    daoId, contractAddress: `pending-${daoId}`, chain: 'celo', chainId: CHAIN_ID, requiredSignatures: 2, totalSigners: 3,
    walletStandard: 'chama', isActive: true,
  } as any).returning();
  await db.insert(vaults).values({
    id: uuidv4(), daoId, treasuryId: daoId, ownerType: 'dao', ownerId: daoId, creatorId: founder, vaultType: 'dao_treasury',
    name: 'T', balance: '0', currency: 'cUSD', address: null, isActive: true,
  } as any);
  await db.insert(daoTreasuryDeployments).values({
    daoId, chainId: CHAIN_ID, status: 'deployment_pending', controlType: 'application_approval',
    requiredSignatures: opts.threshold ?? 2, totalSigners: 3, legacyMultisigWalletId: ms.id,
    expectedSigners: (opts.signers ?? [A, B, C]).map((address, i) => ({ address, name: i === 0 ? 'Founder' : `Elder ${i}` })),
  } as any);
  return daoId;
}

const rowOf = async (daoId: string) =>
  (await db.select().from(daoTreasuryDeployments).where(eq(daoTreasuryDeployments.daoId, daoId)))[0];

describe('verifyTreasuryReadBack', () => {
  const expected = { chainId: CHAIN_ID, signers: [A, B, C], threshold: 2 };

  test('accepts a contract that matches, in any signer order and case', async () => {
    const { chain, state } = fakeChain();
    state.config.signers = [C.toUpperCase().replace('0X', '0x'), A, B];
    expect((await verifyTreasuryReadBack(chain, TREASURY, expected)).ok).toBe(true);
  });

  test.each([
    ['a different signer', { config: { version: 2, mode: 0, signers: [A, B, '0x4444444444444444444444444444444444444444'], requiredSignatures: 2 } }],
    ['a missing signer', { config: { version: 2, mode: 0, signers: [A, B], requiredSignatures: 2 } }],
    ['a different threshold', { config: { version: 2, mode: 0, signers: [A, B, C], requiredSignatures: 3 } }],
    ['an unsupported contract version', { config: { version: 1, mode: 0, signers: [A, B, C], requiredSignatures: 2 } }],
    ['live mode at birth', { config: { version: 2, mode: 1, signers: [A, B, C], requiredSignatures: 2 } }],
    ['no code at the address', { code: '0x' }],
    ['the wrong chain', { chainId: 1 }],
  ])('rejects %s', async (_name, over) => {
    const { chain } = fakeChain(over as Partial<FakeState>);
    const result = await verifyTreasuryReadBack(chain, TREASURY, expected);
    expect(result.ok).toBe(false);
    expect(result.mismatches.length).toBeGreaterThan(0);
  });
});

describe('runDeployment', () => {
  test('deploys, reads back, then records the address everywhere', async () => {
    const daoId = await seedDao();
    const { chain, state } = fakeChain();
    const out = await runDeployment(daoId, chain);
    expect(out).toEqual({ status: 'deployed', address: treasuryFor(daoId) });
    expect(state.deployCalls).toBe(1);
    const row = await rowOf(daoId);
    expect(row.status).toBe('deployed');
    expect(row.controlType).toBe('onchain_multisig');
    expect(row.address).toBe(treasuryFor(daoId));
    expect(row.verifiedAt).toBeTruthy();
    expect(row.deploymentTxHash).toBe('0xabc');
    expect(row.deploymentBlock).toBe(100);
    const [dao] = await db.select().from(daos).where(eq(daos.id, daoId));
    expect(dao.chamaTreasuryAddress).toBe(treasuryFor(daoId));
    const [ms] = await db.select().from(multisigWallets).where(eq(multisigWallets.daoId, daoId));
    expect(ms.contractAddress).toBe(treasuryFor(daoId));
    const [vault] = await db.select().from(vaults).where(eq(vaults.daoId, daoId));
    expect(vault.address).toBe(treasuryFor(daoId));
  });

  test('a contract whose signers do not match is never marked deployed', async () => {
    const daoId = await seedDao();
    const { chain } = fakeChain({ config: { version: 2, mode: 0, signers: [A, B, '0x4444444444444444444444444444444444444444'], requiredSignatures: 2 } });
    const out = await runDeployment(daoId, chain);
    expect(out.status).toBe('failed');
    const row = await rowOf(daoId);
    expect(row.status).toBe('failed');
    expect(row.address).toBeNull();
    expect(row.controlType).toBe('application_approval');
    expect(row.failureReason).toMatch(/signers on chain/);
    const [dao] = await db.select().from(daos).where(eq(daos.id, daoId));
    expect(dao.chamaTreasuryAddress).toBeNull();
  });

  test('a treasury someone else registered under this DAO id is caught by read-back', async () => {
    const daoId = await seedDao();
    const { chain, state } = fakeChain({ config: { version: 2, mode: 0, signers: ['0x4444444444444444444444444444444444444444', B, C], requiredSignatures: 2 } });
    state.registered[daoId] = treasuryFor(daoId);
    const out = await runDeployment(daoId, chain);
    expect(out.status).toBe('failed');
    expect(state.deployCalls).toBe(0);
  });

  test('a crash after submitting leaves the hash on record; recovery finishes without deploying again', async () => {
    const daoId = await seedDao();
    const first = fakeChain({ crashAfterSubmit: true });
    expect((await runDeployment(daoId, first.chain)).status).toBe('waiting');
    let row = await rowOf(daoId);
    expect(row.status).toBe('deployment_pending');
    expect(row.deploymentTxHash).toBe('0xabc');

    // The transaction did land: the factory now knows the treasury.
    const second = fakeChain();
    second.state.registered[daoId] = treasuryFor(daoId);
    await recoverPendingDeployments(second.chain);
    // The shared test database may hold other pending rows; only this DAO matters here.
    expect(second.state.deployedFor).not.toContain(daoId);
    row = await rowOf(daoId);
    expect(row.status).toBe('deployed');
  });

  test('a crash with no transaction on chain and none registered retries and deploys exactly once', async () => {
    const daoId = await seedDao();
    const failing = fakeChain({ failDeploy: true });
    expect((await runDeployment(daoId, failing.chain)).status).toBe('waiting');
    const retry = fakeChain();
    expect((await runDeployment(daoId, retry.chain)).status).toBe('deployed');
    expect(retry.state.deployCalls).toBe(1);
  });

  test('a pending transaction is waited for, not re-sent', async () => {
    const daoId = await seedDao();
    await db.update(daoTreasuryDeployments).set({ deploymentTxHash: '0xabc' }).where(eq(daoTreasuryDeployments.daoId, daoId));
    const { chain, state } = fakeChain({ tx: { state: 'pending' } });
    expect((await runDeployment(daoId, chain)).status).toBe('waiting');
    expect(state.deployCalls).toBe(0);
  });

  test('too few confirmations keeps it pending', async () => {
    const daoId = await seedDao();
    const { chain } = fakeChain({ tx: { state: 'success', blockNumber: 100, confirmations: 1 } });
    expect((await runDeployment(daoId, chain)).status).toBe('waiting');
    expect((await rowOf(daoId)).status).toBe('deployment_pending');
  });

  test('gives up after repeated failures, and only then is the state failed', async () => {
    const daoId = await seedDao();
    const failing = fakeChain({ failDeploy: true });
    for (let i = 0; i < 3; i++) {
      expect((await runDeployment(daoId, failing.chain)).status).toBe('waiting');
    }
    expect((await runDeployment(daoId, failing.chain)).status).toBe('failed');
    expect(failing.state.deployCalls).toBe(3);
  });

  test('two runs at once cannot both deploy', async () => {
    const daoId = await seedDao();
    const { chain, state } = fakeChain();
    const results = await Promise.all([runDeployment(daoId, chain), runDeployment(daoId, chain)]);
    expect(state.deployCalls).toBe(1);
    expect(results.filter((r) => r.status === 'deployed').length).toBeGreaterThanOrEqual(1);
  });

  test('an already deployed treasury is reported, not touched', async () => {
    const daoId = await seedDao();
    const { chain } = fakeChain();
    await runDeployment(daoId, chain);
    const again = fakeChain();
    expect(await runDeployment(daoId, again.chain)).toEqual({ status: 'deployed', address: treasuryFor(daoId) });
    expect(again.state.deployCalls).toBe(0);
  });
});
