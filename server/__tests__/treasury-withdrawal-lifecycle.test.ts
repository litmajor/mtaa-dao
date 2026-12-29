/**
 * End-to-end money flow for an approved withdrawal, in both settlement modes.
 *
 * Ledger mode runs against the database. Live mode runs the REAL ChamaTreasury contract on a local
 * chain (ganache) and drives it through the same code the API uses: the signer flow builds and
 * verifies transactions, the signers send them from their own wallets, and the withdrawal service
 * reconciles from what the chain says. The suite skips the chain part when solc and ganache are not
 * installed (see chama-treasury-v2.contract.test.ts for how to install them).
 */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { ethers } from 'ethers';
import { v4 as uuidv4 } from 'uuid';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '../db';
import {
  daoMemberships,
  daoTreasuryDeployments,
  daos,
  financialOperations,
  proposalExecutionQueue,
  proposals,
  treasuryWithdrawals,
  users,
  vaultTransactions,
  vaults,
} from '../../shared/schema';
import {
  WithdrawalError,
  createWithdrawal,
  finalizeAccounting,
  refreshOpenWithdrawals,
  reopenWithdrawal,
  settleLedger,
  type WithdrawalChain,
} from '../services/treasuryWithdrawalService';
import {
  SignerFlowError,
  createEthersSignerChain,
  prepareSignerTx,
  recordSignerTx,
} from '../services/treasurySignerService';
import { createEthersWithdrawalChain } from '../services/treasuryWithdrawalService';
import { ProposalExecutionService } from '../proposalExecutionService';

// ---------------------------------------------------------------------------
// Database fixtures

const wallet = () => ethers.Wallet.createRandom().address;

async function seedUser(address?: string | null) {
  const id = uuidv4();
  await db.insert(users).values({
    id, username: `u-${id}`, password: 'x',
    walletAddress: address ?? null, walletVerifiedAt: address ? new Date() : null,
  } as any);
  return id;
}

async function seedDao(opts: { officers?: number; deployment?: { chainId: number; address: string } } = {}) {
  const founder = await seedUser();
  const daoId = uuidv4();
  await db.insert(daos).values({
    id: daoId, name: `dao-${daoId}`, description: '', creatorId: founder, founderId: founder,
    daoType: 'savings', access: 'public', memberCount: 3, status: 'active',
  } as any);
  const officers: string[] = [];
  await db.insert(daoMemberships).values({
    userId: founder, daoId, role: 'admin', status: 'approved', isAdmin: true, isElder: true,
  } as any);
  officers.push(founder);
  for (let i = 0; i < (opts.officers ?? 1); i++) {
    const u = await seedUser();
    await db.insert(daoMemberships).values({ userId: u, daoId, role: 'elder', status: 'approved', isElder: true } as any);
    officers.push(u);
  }
  const member = await seedUser();
  await db.insert(daoMemberships).values({ userId: member, daoId, role: 'member', status: 'approved' } as any);
  await db.insert(vaults).values({ id: uuidv4(), daoId, userId: founder, name: 'Treasury', currency: 'cUSD', balance: '0', isActive: true } as any);
  if (opts.deployment) {
    await db.insert(daoTreasuryDeployments).values({
      daoId, chainId: opts.deployment.chainId, status: 'deployed', controlType: 'onchain_multisig',
      address: opts.deployment.address, requiredSignatures: 2, totalSigners: 3, verifiedAt: new Date(),
    } as any);
  }
  return { daoId, founder, officers, member };
}

/** An approved proposal waiting for settlement, as the proposal queue leaves it. */
async function seedApprovedProposal(daoId: string, proposer: string, queueStatus = 'settlement_pending', executionData: any = {}) {
  const proposalId = uuidv4();
  await db.insert(proposals).values({
    id: proposalId, title: 'Pay vendor', description: 'd', proposer, proposerId: proposer, userId: proposer,
    daoId, status: 'passed', voteEndTime: new Date(),
  } as any);
  const executionId = uuidv4();
  await db.insert(proposalExecutionQueue).values({
    id: executionId, proposalId, daoId, scheduledFor: new Date(), executionType: 'treasury_transfer',
    executionData, status: queueStatus,
  } as any);
  return { proposalId, executionId };
}

const rejected = async (p: Promise<unknown>, code: string) => {
  const err = await p.then(() => null, (e) => e);
  expect(err, 'expected a rejection').toBeTruthy();
  expect((err as any).code).toBe(code);
};

const noChain: WithdrawalChain = {
  treasuryMode: async () => { throw new Error('chain must not be read'); },
  stablecoin: async () => { throw new Error('chain must not be read'); },
  readProposal: async () => { throw new Error('chain must not be read'); },
  findExecution: async () => { throw new Error('chain must not be read'); },
  getReceipt: async () => { throw new Error('chain must not be read'); },
  blockNumber: async () => { throw new Error('chain must not be read'); },
};

// ---------------------------------------------------------------------------
const RUN = Math.random().toString(36).slice(2, 8);
describe('ledger mode, end to end', () => {
  test('a group with no on-chain treasury settles a payout with evidence and the books close', async () => {
    const s = await seedDao({ officers: 2 });
    const { proposalId, executionId } = await seedApprovedProposal(s.daoId, s.founder);

    const w = await createWithdrawal(
      { daoId: s.daoId, proposalId, executionId, recipient: '254700111222', amount: '1500.5', currency: 'KES', createdBy: s.founder },
      noChain // no deployment: the chain is never consulted
    );
    expect(w.settlementMode).toBe('ledger');
    expect(w.state).toBe('authorized');
    const [op1] = await db.select().from(financialOperations).where(eq(financialOperations.id, w.operationId!));
    expect(op1.status).toBe('settlement_pending');

    const done = await settleLedger({ withdrawalId: w.id, daoId: s.daoId, userId: s.officers[1], evidenceType: 'manual', evidenceReference: `MPESA-QWE123-${RUN}` });
    expect(done.state).toBe('settled');
    expect(done.accountedAt).not.toBeNull();

    const [op2] = await db.select().from(financialOperations).where(eq(financialOperations.id, w.operationId!));
    expect(op2.status).toBe('completed');
    const vts = await db.select().from(vaultTransactions).where(sql`${vaultTransactions.metadata}->>'withdrawalId' = ${w.id}`);
    expect(vts).toHaveLength(1);
    expect(vts[0].transactionType).toBe('withdrawal');
    expect(Number(vts[0].amount)).toBe(1500.5);
    const [p] = await db.select().from(proposals).where(eq(proposals.id, proposalId));
    expect(p.status).toBe('executed');
    const [q] = await db.select().from(proposalExecutionQueue).where(eq(proposalExecutionQueue.id, executionId));
    expect(q.status).toBe('completed');
  });

  test('running an approved treasury_transfer through the proposal queue creates its withdrawal record, once', async () => {
    const s = await seedDao({ officers: 1 });
    const { proposalId, executionId } = await seedApprovedProposal(s.daoId, s.founder, 'pending', { recipient: '254711000111', amount: '40', currency: 'cUSD' });
    const [row] = await db.select().from(proposalExecutionQueue).where(eq(proposalExecutionQueue.id, executionId));
    const run = () => ProposalExecutionService.executeProposal(row, s.founder, `key-${executionId}`);
    const first = await run();
    expect(first.status).toBe('settlement_pending');
    await run(); // a repeated request with the same key changes nothing
    const ws = await db.select().from(treasuryWithdrawals).where(eq(treasuryWithdrawals.proposalId, proposalId));
    expect(ws).toHaveLength(1);
    expect(ws[0]).toMatchObject({ settlementMode: 'ledger', state: 'authorized', currency: 'cUSD', executionId });
    expect(Number(ws[0].amount)).toBe(40);
    // And it can now settle, which the old flow could not do for this proposal type.
    const done = await settleLedger({ withdrawalId: ws[0].id, daoId: s.daoId, userId: s.officers[1], evidenceType: 'manual', evidenceReference: `Q-1-${RUN}` });
    expect(done.state).toBe('settled');
    const [p] = await db.select().from(proposals).where(eq(proposals.id, proposalId));
    expect(p.status).toBe('executed');
  });

  test('creating the record twice for one proposal gives one withdrawal and one operation', async () => {
    const s = await seedDao();
    const { proposalId } = await seedApprovedProposal(s.daoId, s.founder);
    const input = { daoId: s.daoId, proposalId, recipient: 'r', amount: '10', currency: 'cUSD', createdBy: s.founder };
    const [a, b] = await Promise.all([createWithdrawal(input, noChain), createWithdrawal(input, noChain)]);
    expect(a.id).toBe(b.id);
    const rows = await db.select().from(treasuryWithdrawals).where(eq(treasuryWithdrawals.proposalId, proposalId));
    expect(rows).toHaveLength(1);
  });

  test('settling twice never pays twice: same evidence is idempotent, other evidence is refused', async () => {
    const s = await seedDao({ officers: 2 });
    const { proposalId } = await seedApprovedProposal(s.daoId, s.founder);
    const w = await createWithdrawal({ daoId: s.daoId, proposalId, recipient: 'r', amount: '10', currency: 'cUSD', createdBy: s.founder }, noChain);
    const args = { withdrawalId: w.id, daoId: s.daoId, userId: s.officers[1], evidenceType: 'manual' as const };
    await settleLedger({ ...args, evidenceReference: `R-1-${RUN}` });
    const again = await settleLedger({ ...args, evidenceReference: `R-1-${RUN}` });
    expect(again.state).toBe('settled');
    await rejected(settleLedger({ ...args, evidenceReference: `R-2-${RUN}` }), 'ALREADY_SETTLED');
    const vts = await db.select().from(vaultTransactions).where(sql`${vaultTransactions.metadata}->>'withdrawalId' = ${w.id}`);
    expect(vts).toHaveLength(1);
  });

  test('two officers settling at once: exactly one wins', async () => {
    const s = await seedDao({ officers: 2 });
    const { proposalId } = await seedApprovedProposal(s.daoId, s.founder);
    const w = await createWithdrawal({ daoId: s.daoId, proposalId, recipient: 'r', amount: '10', currency: 'cUSD', createdBy: s.founder }, noChain);
    const results = await Promise.allSettled([
      settleLedger({ withdrawalId: w.id, daoId: s.daoId, userId: s.officers[1], evidenceType: 'manual', evidenceReference: `A-1-${RUN}` }),
      settleLedger({ withdrawalId: w.id, daoId: s.daoId, userId: s.officers[2], evidenceType: 'manual', evidenceReference: `B-1-${RUN}` }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const vts = await db.select().from(vaultTransactions).where(sql`${vaultTransactions.metadata}->>'withdrawalId' = ${w.id}`);
    expect(vts).toHaveLength(1);
  });

  test('controls: members cannot settle, a payout to yourself is refused, a receipt cannot be reused', async () => {
    const s = await seedDao({ officers: 1 });
    const p1 = await seedApprovedProposal(s.daoId, s.founder);
    const w1 = await createWithdrawal({ daoId: s.daoId, proposalId: p1.proposalId, recipient: 'someone', amount: '10', currency: 'cUSD', createdBy: s.founder }, noChain);
    await rejected(settleLedger({ withdrawalId: w1.id, daoId: s.daoId, userId: s.member, evidenceType: 'manual', evidenceReference: 'X' }), 'NOT_AUTHORISED');
    await rejected(settleLedger({ withdrawalId: w1.id, daoId: s.daoId, userId: s.officers[1], evidenceType: 'manual', evidenceReference: '' }), 'BAD_EVIDENCE');

    // The recipient is the officer's own user id.
    const p2 = await seedApprovedProposal(s.daoId, s.founder);
    const w2 = await createWithdrawal({ daoId: s.daoId, proposalId: p2.proposalId, recipient: s.officers[1], amount: '10', currency: 'cUSD', createdBy: s.founder }, noChain);
    await rejected(settleLedger({ withdrawalId: w2.id, daoId: s.daoId, userId: s.officers[1], evidenceType: 'manual', evidenceReference: 'Y' }), 'SELF_PAYOUT');

    await settleLedger({ withdrawalId: w1.id, daoId: s.daoId, userId: s.officers[1], evidenceType: 'manual', evidenceReference: `SAME-${RUN}` });
    await rejected(settleLedger({ withdrawalId: w2.id, daoId: s.daoId, userId: s.founder, evidenceType: 'manual', evidenceReference: `SAME-${RUN}` }), 'EVIDENCE_REUSED');
    // Another DAO's officer cannot reach this withdrawal.
    const other = await seedDao();
    await rejected(settleLedger({ withdrawalId: w2.id, daoId: other.daoId, userId: other.founder, evidenceType: 'manual', evidenceReference: 'Z' }), 'NOT_FOUND');
  });

  test('a crash after the payout was recorded but before the books closed is finished by the worker, once', async () => {
    const s = await seedDao();
    const { proposalId, executionId } = await seedApprovedProposal(s.daoId, s.founder);
    const w = await createWithdrawal({ daoId: s.daoId, proposalId, executionId, recipient: 'r', amount: '25', currency: 'cUSD', createdBy: s.founder }, noChain);
    // The state after settleLedger's first step and a crash: settled, evidence kept, nothing accounted.
    await db.update(treasuryWithdrawals).set({
      state: 'settled', evidenceType: 'manual', evidenceReference: `CRASH-1-${RUN}`, settledBy: s.founder, settledAt: new Date(),
    }).where(eq(treasuryWithdrawals.id, w.id));

    await refreshOpenWithdrawals({ daoId: s.daoId, chain: noChain });
    await refreshOpenWithdrawals({ daoId: s.daoId, chain: noChain });
    await finalizeAccounting(w.id);

    const [after] = await db.select().from(treasuryWithdrawals).where(eq(treasuryWithdrawals.id, w.id));
    expect(after.accountedAt).not.toBeNull();
    const [op] = await db.select().from(financialOperations).where(eq(financialOperations.id, w.operationId!));
    expect(op.status).toBe('completed');
    const vts = await db.select().from(vaultTransactions).where(sql`${vaultTransactions.metadata}->>'withdrawalId' = ${w.id}`);
    expect(vts).toHaveLength(1);
    const [p] = await db.select().from(proposals).where(eq(proposals.id, proposalId));
    expect(p.status).toBe('executed');
  });

  test('the accounting step run by several workers at once books the payout once and does not fail', async () => {
    const s = await seedDao();
    const { proposalId } = await seedApprovedProposal(s.daoId, s.founder);
    const w = await createWithdrawal({ daoId: s.daoId, proposalId, recipient: 'r', amount: '12', currency: 'cUSD', createdBy: s.founder }, noChain);
    await db.update(treasuryWithdrawals).set({
      state: 'settled', evidenceType: 'manual', evidenceReference: `CONC-1-${RUN}`, settledBy: s.founder, settledAt: new Date(),
    }).where(eq(treasuryWithdrawals.id, w.id));
    const results = await Promise.allSettled([finalizeAccounting(w.id), finalizeAccounting(w.id), finalizeAccounting(w.id), finalizeAccounting(w.id)]);
    expect(results.filter((r) => r.status === 'rejected')).toEqual([]);
    const vts = await db.select().from(vaultTransactions).where(sql`${vaultTransactions.metadata}->>'withdrawalId' = ${w.id}`);
    expect(vts).toHaveLength(1);
    const [op] = await db.select().from(financialOperations).where(eq(financialOperations.id, w.operationId!));
    expect(op.status).toBe('completed');
  });

  test('a deployed treasury that is still in ledger-only mode uses the ledger path', async () => {
    const s = await seedDao({ deployment: { chainId: 42220, address: ethers.getAddress(wallet()) } });
    const { proposalId } = await seedApprovedProposal(s.daoId, s.founder);
    const chain: WithdrawalChain = { ...noChain, treasuryMode: async () => 'ledger_only' };
    const w = await createWithdrawal({ daoId: s.daoId, proposalId, recipient: 'r', amount: '10', currency: 'cUSD', createdBy: s.founder }, chain);
    expect(w.settlementMode).toBe('ledger');
  });

  test('if the chain cannot be read the withdrawal is not created, so a mode is never guessed', async () => {
    const s = await seedDao({ deployment: { chainId: 42220, address: ethers.getAddress(wallet()) } });
    const { proposalId } = await seedApprovedProposal(s.daoId, s.founder);
    await expect(createWithdrawal(
      { daoId: s.daoId, proposalId, recipient: 'r', amount: '10', currency: 'cUSD', createdBy: s.founder }, noChain
    )).rejects.toThrow(/chain must not be read/);
    const rows = await db.select().from(treasuryWithdrawals).where(eq(treasuryWithdrawals.proposalId, proposalId));
    expect(rows).toHaveLength(0);
  });

  test('an unapproved proposal cannot become a withdrawal', async () => {
    const s = await seedDao();
    const { proposalId } = await seedApprovedProposal(s.daoId, s.founder);
    await db.update(proposals).set({ status: 'active' } as any).where(eq(proposals.id, proposalId));
    await rejected(createWithdrawal({ daoId: s.daoId, proposalId, recipient: 'r', amount: '10', currency: 'cUSD', createdBy: s.founder }, noChain), 'NOT_APPROVED');
  });
});

// ---------------------------------------------------------------------------
// Live mode: real contract

const ROOT = path.resolve(__dirname, '../..');
const extra = process.env.CONTRACT_TEST_MODULES;
const req = createRequire(extra ? path.join(extra, 'x.js') : import.meta.url);
let solc: any;
let ganache: any;
try {
  solc = req('solc');
  ganache = req('ganache');
} catch {
  /* tools not installed: live-mode suite skips */
}

function compile() {
  const files = ['contracts/ChamaTreasury.sol', 'contracts/ChamaTreasuryFactory.sol', 'contracts/PlatformRegistry.sol', 'test/MockERC20.sol'];
  const sources: Record<string, { content: string }> = {};
  for (const f of files) sources[f] = { content: fs.readFileSync(path.join(ROOT, f), 'utf8') };
  const findImport = (p: string) => {
    for (const base of [ROOT, path.join(ROOT, 'node_modules')]) {
      const fp = path.join(base, p);
      if (fs.existsSync(fp)) return { contents: fs.readFileSync(fp, 'utf8') };
    }
    return { error: `not found: ${p}` };
  };
  const out = JSON.parse(solc.compile(JSON.stringify({
    language: 'Solidity', sources,
    settings: { optimizer: { enabled: true, runs: 1 }, viaIR: true, evmVersion: 'shanghai', outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } } },
  }), { import: findImport }));
  const errors = (out.errors || []).filter((e: any) => e.severity === 'error');
  if (errors.length) throw new Error(errors.map((e: any) => e.formattedMessage).join('\n'));
  const art: Record<string, { abi: any; bytecode: string }> = {};
  for (const f of Object.keys(out.contracts)) for (const c of Object.keys(out.contracts[f])) {
    const o = out.contracts[f][c];
    if (o.evm?.bytecode?.object) art[c] = { abi: o.abi, bytecode: '0x' + o.evm.bytecode.object };
  }
  return art;
}

/** Token decimals under test: 18 by default (Mento dollar); the *.usdc.test.ts wrappers run the same suite with 6 (USDC/USDT). */
const DEC = Number(process.env.TEST_TOKEN_DECIMALS ?? 18);
const UNIT = 10n ** BigInt(DEC);
const DAY = 24 * 3600;
const PORT = 18545 + Math.floor(Math.random() * 1000);
const CHAIN_ID = 42220; // Celo's id, which the deployment table already knows
const AdminAction = { ACTIVATE_LIVE: 5 };

describe.skipIf(!solc || !ganache)('live mode, real contract on a local chain', () => {
  let art: ReturnType<typeof compile>;
  let server: any;
  let rpc: ethers.JsonRpcProvider;
  let accounts: ethers.JsonRpcSigner[];
  let addr: string[];
  let stable: ethers.Contract;
  let factory: ethers.Contract;
  const signerChain = () => createEthersSignerChain();
  const wChain = () => createEthersWithdrawalChain();

  const mine = (n = 1) => (async () => { for (let i = 0; i < n; i++) await rpc.send('evm_mine', []); })();
  const advance = async (seconds: number) => { await rpc.send('evm_increaseTime', [seconds]); await mine(); };

  async function deploy(name: string, ...args: any[]) {
    const c = await new ethers.ContractFactory(art[name].abi, art[name].bytecode, accounts[0]).deploy(...args);
    await c.waitForDeployment();
    return c;
  }

  /** A treasury with signers = ganache accounts 1..3 (threshold 2), switched to live mode and funded. */
  async function liveDao() {
    const daoKey = `e2e-${uuidv4()}`;
    await (await factory.deployTreasury('E2E Chama', daoKey, [addr[1], addr[2], addr[3]], ['A', 'B', 'C'], 2, 2)).wait();
    const treasuryAddr = ethers.getAddress(await factory.getTreasuryByDaoId(daoKey));
    const t = new ethers.Contract(treasuryAddr, art.ChamaTreasury.abi, rpc);
    // Activate live mode through the contract's own quorum rules (test fixture; Phase 4 builds the product flow).
    const as = (i: number) => t.connect(accounts[i]) as ethers.Contract;
    const id = await as(1).proposeAdmin.staticCall(AdminAction.ACTIVATE_LIVE, ethers.ZeroAddress, ethers.ZeroAddress, 0, 0, 0, '');
    await (await as(1).proposeAdmin(AdminAction.ACTIVATE_LIVE, ethers.ZeroAddress, ethers.ZeroAddress, 0, 0, 0, '')).wait();
    await (await as(2).confirmProposal(id)).wait();
    await advance(Number(await t.largeTransferDelay()) + 1);
    await (await as(1).executeProposal(id)).wait();
    expect(Number(await t.mode())).toBe(1);
    await (await stable.mint(treasuryAddr, 1000n * UNIT)).wait();

    const signerUsers = [] as string[];
    for (const i of [1, 2, 3]) signerUsers.push(await seedUser(addr[i]));
    const s = await seedDao({ deployment: { chainId: CHAIN_ID, address: treasuryAddr } });
    for (const u of signerUsers) {
      await db.insert(daoMemberships).values({ userId: u, daoId: s.daoId, role: 'elder', status: 'approved', isElder: true } as any);
    }
    return { ...s, t, treasuryAddr, signerUsers };
  }

  /** What a signer's wallet does: take the unsigned tx from MtaaDAO, send it, hand back the hash. */
  async function signerSends(daoId: string, userId: string, account: number, action: string, params: Record<string, any>) {
    const prepared = await prepareSignerTx({ daoId, userId, action, params }, signerChain());
    // ganache's estimate leaves too little headroom behind a minimal proxy; real nodes search for the limit
    const gas = await accounts[account].estimateGas({ to: prepared.to, data: prepared.data });
    const tx = await accounts[account].sendTransaction({ to: prepared.to, data: prepared.data, gasLimit: (gas * 13n) / 10n });
    await tx.wait();
    return tx.hash;
  }

  async function newWithdrawal(d: Awaited<ReturnType<typeof liveDao>>, amount = '10', recipientIdx = 7) {
    const { proposalId, executionId } = await seedApprovedProposal(d.daoId, d.founder);
    const w = await createWithdrawal(
      { daoId: d.daoId, proposalId, executionId, recipient: addr[recipientIdx], amount, currency: 'cUSD', createdBy: d.founder },
      wChain()
    );
    return { w, proposalId, executionId };
  }

  const stateOf = async (id: string) => (await db.select().from(treasuryWithdrawals).where(eq(treasuryWithdrawals.id, id)))[0];
  const reconcile = (daoId: string) => refreshOpenWithdrawals({ daoId, chain: wChain() });

  beforeAll(async () => {
    process.env.CELO_RPC_URL = `http://127.0.0.1:${PORT}`;
    process.env.TREASURY_CONFIRMATIONS = '3';
    art = compile();
    server = ganache.server({
      logging: { quiet: true },
      chain: { hardfork: 'shanghai', chainId: CHAIN_ID },
      wallet: { totalAccounts: 10, defaultBalance: 1000 },
    });
    await server.listen(PORT);
    rpc = new ethers.JsonRpcProvider(process.env.CELO_RPC_URL, undefined, { staticNetwork: ethers.Network.from(CHAIN_ID) });
    accounts = await Promise.all([0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => rpc.getSigner(i)));
    addr = await Promise.all(accounts.map((a) => a.getAddress()));
    stable = await deploy('MockERC20', DEC === 6 ? 'USDC' : 'cUSD', DEC === 6 ? 'USDC' : 'cUSD', DEC);
    const registry = await deploy('PlatformRegistry', addr[0], 30, addr[6]);
    const impl = await deploy('ChamaTreasury');
    factory = await deploy('ChamaTreasuryFactory', await stable.getAddress(), addr[0], await impl.getAddress());
    await (await (factory as any).setRegistry(await registry.getAddress())).wait();
  }, 240000);

  afterAll(async () => {
    rpc?.destroy();
    await server?.close();
  });

  test('full lifecycle: instruction, proposal, approvals, timelock, execution, reconciliation, books', async () => {
    const d = await liveDao();
    const { w, proposalId, executionId } = await newWithdrawal(d, '10');
    expect(w.settlementMode).toBe('onchain');
    expect(w.state).toBe('awaiting_chain');

    // The signer cannot change what is proposed: recipient and amount come from the approved record.
    const prepared = await prepareSignerTx(
      { daoId: d.daoId, userId: d.signerUsers[0], action: 'proposeWithdrawal', params: { withdrawalId: w.id, recipient: addr[8], amount: '999' } },
      signerChain()
    );
    const decoded = new ethers.Interface(art.ChamaTreasury.abi).parseTransaction({ data: prepared.data })!;
    expect(decoded.args[0]).toBe(ethers.getAddress(addr[7]));
    expect(decoded.args[1]).toBe(10n * UNIT);

    const before = await stable.balanceOf(addr[7]);
    const proposeHash = await signerSends(d.daoId, d.signerUsers[0], 1, 'proposeWithdrawal', { withdrawalId: w.id });
    const action = await recordSignerTx({ daoId: d.daoId, userId: d.signerUsers[0], txHash: proposeHash }, signerChain());
    expect(action.proposalId).not.toBeNull();

    await reconcile(d.daoId);
    let row = await stateOf(w.id);
    expect(row.state).toBe('proposed');
    expect(row.onchainProposalId).toBe(action.proposalId);
    expect(row.confirmations).toBe(1); // the proposer counts as the first approval

    // A second signer confirms from their own wallet.
    const confirmHash = await signerSends(d.daoId, d.signerUsers[1], 2, 'confirmProposal', { proposalId: row.onchainProposalId });
    await recordSignerTx({ daoId: d.daoId, userId: d.signerUsers[1], txHash: confirmHash }, signerChain());
    await reconcile(d.daoId);
    row = await stateOf(w.id);
    expect(row.confirmations).toBe(2);

    // Execution before the timelock is refused by the contract, and the platform reports why.
    await rejected(prepareSignerTx({ daoId: d.daoId, userId: d.signerUsers[2], action: 'executeProposal', params: { proposalId: row.onchainProposalId } }, signerChain()), 'WOULD_REVERT');
    expect(await stable.balanceOf(addr[7])).toBe(before);

    await advance(Number(await d.t.largeTransferDelay()) + 1);
    const execHash = await signerSends(d.daoId, d.signerUsers[2], 3, 'executeProposal', { proposalId: row.onchainProposalId });
    await recordSignerTx({ daoId: d.daoId, userId: d.signerUsers[2], txHash: execHash }, signerChain());

    // Included, but not yet deep enough: money is not reported as disbursed.
    await reconcile(d.daoId);
    row = await stateOf(w.id);
    expect(row.state).toBe('execution_included');
    expect(row.accountedAt).toBeNull();
    const [pBefore] = await db.select().from(proposals).where(eq(proposals.id, proposalId));
    expect(pBefore.status).toBe('passed');

    await mine(3);
    await reconcile(d.daoId);
    row = await stateOf(w.id);
    expect(row.state).toBe('reconciled');
    expect(row.executionTxHash).toBe(execHash.toLowerCase());
    expect(row.accountedAt).not.toBeNull();

    // The chain moved the money, net of the fee (the registry fee is 30 bps).
    const received = (await stable.balanceOf(addr[7])) - before;
    expect(received).toBe(10n * UNIT - (10n * UNIT * 30n) / 10000n);

    const [op] = await db.select().from(financialOperations).where(eq(financialOperations.id, w.operationId!));
    expect(op.status).toBe('completed');
    const vts = await db.select().from(vaultTransactions).where(sql`${vaultTransactions.metadata}->>'withdrawalId' = ${w.id}`);
    expect(vts).toHaveLength(1);
    expect(vts[0].transactionHash).toBe(execHash.toLowerCase());
    const [p] = await db.select().from(proposals).where(eq(proposals.id, proposalId));
    expect(p.status).toBe('executed');
    const [q] = await db.select().from(proposalExecutionQueue).where(eq(proposalExecutionQueue.id, executionId));
    expect(q.status).toBe('completed');
  }, 120000);

  test('a signer proposing something different under the same reason is never linked to the instruction', async () => {
    const d = await liveDao();
    const { w } = await newWithdrawal(d, '10');
    // A signer sends a proposal straight to the contract: right reason text, wrong recipient and amount.
    const t = d.t.connect(accounts[1]) as ethers.Contract;
    const rogue = await t.proposeWithdrawal(addr[8], 500n * UNIT, 0, `mtaadao:withdrawal:${w.id}`, 0, 0);
    await rogue.wait();
    await recordSignerTx({ daoId: d.daoId, userId: d.signerUsers[0], txHash: rogue.hash }, signerChain());
    await reconcile(d.daoId);
    expect((await stateOf(w.id)).state).toBe('awaiting_chain');
    expect((await stateOf(w.id)).onchainProposalId).toBeNull();

    // The legitimate proposal still links.
    const h = await signerSends(d.daoId, d.signerUsers[1], 2, 'proposeWithdrawal', { withdrawalId: w.id });
    await recordSignerTx({ daoId: d.daoId, userId: d.signerUsers[1], txHash: h }, signerChain());
    await reconcile(d.daoId);
    expect((await stateOf(w.id)).state).toBe('proposed');
  }, 120000);

  test('a compromised backend that rewrites the internal record cannot make an execution look authorized', async () => {
    const d = await liveDao();
    const { w } = await newWithdrawal(d, '10');
    const h = await signerSends(d.daoId, d.signerUsers[0], 1, 'proposeWithdrawal', { withdrawalId: w.id });
    await recordSignerTx({ daoId: d.daoId, userId: d.signerUsers[0], txHash: h }, signerChain());
    await reconcile(d.daoId);
    const linked = await stateOf(w.id);
    expect(linked.state).toBe('proposed');

    // Someone with database access changes the approved payee and amount after the proposal exists.
    await db.update(treasuryWithdrawals).set({ recipient: addr[8], amount: '900' }).where(eq(treasuryWithdrawals.id, w.id));

    // The signers, who read the chain, approve and execute what was actually proposed.
    await (await (d.t.connect(accounts[2]) as ethers.Contract).confirmProposal(linked.onchainProposalId!)).wait();
    await advance(Number(await d.t.largeTransferDelay()) + 1);
    await (await (d.t.connect(accounts[3]) as ethers.Contract).executeProposal(linked.onchainProposalId!)).wait();
    await mine(3);
    await reconcile(d.daoId);

    const row = await stateOf(w.id);
    expect(row.state).toBe('reconciliation_required'); // flagged, never closed as authorized
    expect(row.failureReason).toMatch(/differs from the approved instruction/);
    const vts = await db.select().from(vaultTransactions).where(sql`${vaultTransactions.metadata}->>'withdrawalId' = ${w.id}`);
    expect(vts).toHaveLength(0); // nothing booked as disbursed
  }, 120000);

  test('backend crash: the execution happened on chain but was never recorded. Recovery finds it and cannot pay twice', async () => {
    const d = await liveDao();
    const { w } = await newWithdrawal(d, '20');
    const h = await signerSends(d.daoId, d.signerUsers[0], 1, 'proposeWithdrawal', { withdrawalId: w.id });
    await recordSignerTx({ daoId: d.daoId, userId: d.signerUsers[0], txHash: h }, signerChain());
    await reconcile(d.daoId);
    const id = (await stateOf(w.id)).onchainProposalId!;
    await (await (d.t.connect(accounts[2]) as ethers.Contract).confirmProposal(id)).wait();
    await advance(Number(await d.t.largeTransferDelay()) + 1);
    // Executed straight from the wallet. The platform never saw the transaction (it "crashed").
    const before = await stable.balanceOf(addr[7]);
    await (await (d.t.connect(accounts[3]) as ethers.Contract).executeProposal(id)).wait();
    await mine(3);

    for (let i = 0; i < 3; i++) await reconcile(d.daoId); // retries, including after "restart"
    await Promise.all([reconcile(d.daoId), reconcile(d.daoId)]); // two workers at once

    const row = await stateOf(w.id);
    expect(row.state).toBe('reconciled');
    expect(row.executionTxHash).not.toBeNull();
    const vts = await db.select().from(vaultTransactions).where(sql`${vaultTransactions.metadata}->>'withdrawalId' = ${w.id}`);
    expect(vts).toHaveLength(1);
    const received = (await stable.balanceOf(addr[7])) - before;
    expect(received).toBe(20n * UNIT - (20n * UNIT * 30n) / 10000n); // paid once

    // Nobody, including a worker or a repeated request, can execute it again: the contract refuses.
    await rejected(prepareSignerTx({ daoId: d.daoId, userId: d.signerUsers[2], action: 'executeProposal', params: { proposalId: id } }, signerChain()), 'WOULD_REVERT');
  }, 120000);

  test('a chain reorganisation after inclusion is flagged, and nothing is booked as disbursed', async () => {
    const d = await liveDao();
    const { w, proposalId } = await newWithdrawal(d, '5');
    const h = await signerSends(d.daoId, d.signerUsers[0], 1, 'proposeWithdrawal', { withdrawalId: w.id });
    await recordSignerTx({ daoId: d.daoId, userId: d.signerUsers[0], txHash: h }, signerChain());
    await reconcile(d.daoId);
    const id = (await stateOf(w.id)).onchainProposalId!;
    await (await (d.t.connect(accounts[2]) as ethers.Contract).confirmProposal(id)).wait();
    await advance(Number(await d.t.largeTransferDelay()) + 1);

    const snapshot = await rpc.send('evm_snapshot', []);
    await (await (d.t.connect(accounts[3]) as ethers.Contract).executeProposal(id)).wait();
    await reconcile(d.daoId);
    expect((await stateOf(w.id)).state).toBe('execution_included');

    await rpc.send('evm_revert', [snapshot]); // the block with the execution is gone
    await reconcile(d.daoId);
    const row = await stateOf(w.id);
    expect(row.state).toBe('reconciliation_required');
    expect(row.accountedAt).toBeNull();
    const [p] = await db.select().from(proposals).where(eq(proposals.id, proposalId));
    expect(p.status).toBe('passed');
    const vts = await db.select().from(vaultTransactions).where(sql`${vaultTransactions.metadata}->>'withdrawalId' = ${w.id}`);
    expect(vts).toHaveLength(0);
  }, 120000);

  test('an expired proposal is marked expired, can be reopened, and the old chain proposal is not reused', async () => {
    const d = await liveDao();
    const { w } = await newWithdrawal(d, '7');
    const h1 = await signerSends(d.daoId, d.signerUsers[0], 1, 'proposeWithdrawal', { withdrawalId: w.id });
    await recordSignerTx({ daoId: d.daoId, userId: d.signerUsers[0], txHash: h1 }, signerChain());
    await reconcile(d.daoId);
    const firstId = (await stateOf(w.id)).onchainProposalId!;

    await advance(Number(await d.t.largeTransferDelay()) + 8 * DAY); // past the 7-day expiry window
    await reconcile(d.daoId);
    expect((await stateOf(w.id)).state).toBe('expired');

    await rejected(reopenWithdrawal({ withdrawalId: w.id, daoId: d.daoId, userId: d.member }), 'NOT_AUTHORISED');
    const reopened = await reopenWithdrawal({ withdrawalId: w.id, daoId: d.daoId, userId: d.founder });
    expect(reopened.state).toBe('awaiting_chain');
    expect(reopened.attempt).toBe(2);
    await reconcile(d.daoId);
    expect((await stateOf(w.id)).state).toBe('awaiting_chain'); // the old proposal is not picked up again

    const h2 = await signerSends(d.daoId, d.signerUsers[1], 2, 'proposeWithdrawal', { withdrawalId: w.id });
    await recordSignerTx({ daoId: d.daoId, userId: d.signerUsers[1], txHash: h2 }, signerChain());
    await reconcile(d.daoId);
    const row = await stateOf(w.id);
    expect(row.state).toBe('proposed');
    expect(row.onchainProposalId).not.toBe(firstId);
  }, 120000);

  test('a proposal cancelled on chain ends as cancelled and moves no money', async () => {
    const d = await liveDao();
    const { w } = await newWithdrawal(d, '3');
    const h = await signerSends(d.daoId, d.signerUsers[0], 1, 'proposeWithdrawal', { withdrawalId: w.id });
    await recordSignerTx({ daoId: d.daoId, userId: d.signerUsers[0], txHash: h }, signerChain());
    await reconcile(d.daoId);
    const id = (await stateOf(w.id)).onchainProposalId!;
    const ch = await signerSends(d.daoId, d.signerUsers[0], 1, 'cancelProposal', { proposalId: id }); // the proposer cancels their own
    await recordSignerTx({ daoId: d.daoId, userId: d.signerUsers[0], txHash: ch }, signerChain());
    await reconcile(d.daoId);
    const row = await stateOf(w.id);
    expect(row.state).toBe('cancelled');
    expect(row.accountedAt).toBeNull();
  }, 120000);

  test('the two paths never mix: a ledger settlement of an on-chain withdrawal is refused', async () => {
    const d = await liveDao();
    const { w } = await newWithdrawal(d, '2');
    await rejected(settleLedger({ withdrawalId: w.id, daoId: d.daoId, userId: d.founder, evidenceType: 'manual', evidenceReference: `MIX-1-${RUN}` }), 'WRONG_MODE');
    expect((await stateOf(w.id)).state).toBe('awaiting_chain');
  }, 60000);

  test('the platform cannot create a withdrawal proposal on its own: no withdrawalId, no transaction', async () => {
    const d = await liveDao();
    await rejected(
      prepareSignerTx({ daoId: d.daoId, userId: d.signerUsers[0], action: 'proposeWithdrawal', params: { recipient: addr[8], amount: '1' } }, signerChain()),
      'BAD_PARAMS'
    );
  }, 60000);
});

void WithdrawalError;
void SignerFlowError;
void and;
