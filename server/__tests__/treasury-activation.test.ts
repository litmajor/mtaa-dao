/**
 * Going live, end to end: readiness, the DAO's vote, the signers' own transactions on the real
 * contract (local chain), cut-over, and funding the live treasury.
 */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { ethers } from 'ethers';
import { v4 as uuidv4 } from 'uuid';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '../db';
import {
  daoMemberships,
  daos,
  users,
  daoRotationCycles,
  proposals,
  treasuryActivations,
  treasuryWithdrawals,
  vaultTransactions,
  vaults,
} from '../../shared/schema';
import {
  ACTIVATE_LIVE_ACTION,
  GOVERNANCE_PROPOSAL_TYPE,
  checkReadiness,
  detectOutOfBandActivation,
  prepareActivation,
  prepareDeposit,
  recordDeposit,
  refreshOpenActivations,
  requestActivation,
  cancelActivation,
  createEthersActivationChain,
  type ActivationChain,
} from '../services/treasuryActivationService';
import {
  createEthersWithdrawalChain,
  createWithdrawal,
  settleLedger,
  refreshOpenWithdrawals,
} from '../services/treasuryWithdrawalService';
import { createEthersSignerChain, prepareSignerTx, recordSignerTx } from '../services/treasurySignerService';
import { compile, ganache, seedApprovedProposal, seedDao, seedUser, solc, wallet } from './helpers/treasuryTestKit';

/** Token decimals under test: 18 by default (Mento dollar); the *.usdc.test.ts wrappers run the same suite with 6 (USDC/USDT). */
const DEC = Number(process.env.TEST_TOKEN_DECIMALS ?? 18);
const UNIT = 10n ** BigInt(DEC);
const PORT = 19545 + Math.floor(Math.random() * 1000);
const CHAIN_ID = 42220;

const rejected = async (p: Promise<unknown>, code: string) => {
  const err = await p.then(() => null, (e) => e);
  expect(err, 'expected a rejection').toBeTruthy();
  expect((err as any).code).toBe(code);
};

/** A governance proposal the DAO passed to approve going live. */
async function seedVote(daoId: string, proposer: string, over: Partial<{ type: string; status: string }> = {}) {
  const id = uuidv4();
  await db.insert(proposals).values({
    id, title: 'Go live', description: 'd', proposer, proposerId: proposer, userId: proposer, daoId,
    status: over.status ?? 'passed', proposalType: over.type ?? GOVERNANCE_PROPOSAL_TYPE, voteEndTime: new Date(),
  } as any);
  return id;
}

// ---------------------------------------------------------------------------
describe('readiness and the DAO vote (database, fake chain)', () => {
  const addrs = [wallet(), wallet(), wallet()].map((a) => ethers.getAddress(a));
  const fakeChain = (over: Partial<ActivationChain> = {}): ActivationChain => ({
    chainId: async () => CHAIN_ID,
    treasuryMode: async () => 'ledger_only',
    signers: async () => addrs,
    threshold: async () => 2,
    stablecoin: async () => { throw new Error('not used'); },
    readProposal: async () => { throw new Error('not used'); },
    findExecution: async () => { throw new Error('not used'); },
    getReceipt: async () => { throw new Error('not used'); },
    blockNumber: async () => { throw new Error('not used'); },
    tokenBalance: async () => { throw new Error('not used'); },
    allowance: async () => { throw new Error('not used'); },
    ...over,
  });

  // Each test needs its own signer wallets so the wallet columns never collide.
  const signersFor = async (daoId: string) => {
    const list = [wallet(), wallet(), wallet()].map((a) => ethers.getAddress(a));
    for (const a of list) {
      const u = await seedUser(a);
      await db.insert(daoMemberships).values({ userId: u, daoId, role: 'elder', status: 'approved', isElder: true } as any);
    }
    return list;
  };

  test('a verified 3-signer treasury in ledger mode with nothing open is ready', async () => {
    const s = await seedDao({ officers: 1, deployment: { chainId: CHAIN_ID, address: ethers.getAddress(wallet()) } });
    const signers = await signersFor(s.daoId);
    const r = await checkReadiness(s.daoId, fakeChain({ signers: async () => signers }));
    expect(r.blockers).toEqual([]);
    expect(r.ready).toBe(true);
  });

  test('every way the switch could go wrong is a named blocker', async () => {
    // No treasury at all: a group under three signers never gets one.
    const bare = await seedDao();
    expect((await checkReadiness(bare.daoId, fakeChain())).blockers.map((b) => b.code)).toEqual(['NO_TREASURY']);

    // A signer who is not a member with a verified wallet.
    const s = await seedDao({ officers: 1, deployment: { chainId: CHAIN_ID, address: ethers.getAddress(wallet()) } });
    const signers = await signersFor(s.daoId);
    const stranger = ethers.getAddress(wallet());
    let r = await checkReadiness(s.daoId, fakeChain({ signers: async () => [signers[0], signers[1], stranger] }));
    expect(r.blockers.map((b) => b.code)).toEqual(['SIGNER_NOT_MEMBER']);

    // Already live, wrong chain.
    r = await checkReadiness(s.daoId, fakeChain({ signers: async () => signers, treasuryMode: async () => 'live_vault' }));
    expect(r.blockers.map((b) => b.code)).toContain('ALREADY_LIVE');
    r = await checkReadiness(s.daoId, fakeChain({ signers: async () => signers, chainId: async () => 1 }));
    expect(r.blockers.map((b) => b.code)).toEqual(['WRONG_CHAIN']);

    // An approved payout that only the ledger could still settle.
    const p = await seedApprovedProposal(s.daoId, s.founder);
    const w = await createWithdrawal({ daoId: s.daoId, proposalId: p.proposalId, recipient: 'r', amount: '5', currency: 'cUSD', createdBy: s.founder }, fakeChain({ signers: async () => signers }));
    r = await checkReadiness(s.daoId, fakeChain({ signers: async () => signers }));
    expect(r.blockers.map((b) => b.code)).toContain('OPEN_LEDGER_PAYOUTS');
    await db.update(treasuryWithdrawals).set({ state: 'reconciliation_required' }).where(eq(treasuryWithdrawals.id, w.id));
    r = await checkReadiness(s.daoId, fakeChain({ signers: async () => signers }));
    expect(r.blockers.map((b) => b.code)).toContain('UNRECONCILED_PAYOUTS');

    // A rotation payout in flight, and the rotation group type itself.
    const s2 = await seedDao({ officers: 1, deployment: { chainId: CHAIN_ID, address: ethers.getAddress(wallet()) } });
    const sg2 = await signersFor(s2.daoId);
    await db.insert(daoRotationCycles).values({
      daoId: s2.daoId, cycleNumber: 1, recipientUserId: s2.member, status: 'pending_b2c_payout', startDate: new Date(),
    } as any);
    r = await checkReadiness(s2.daoId, fakeChain({ signers: async () => sg2 }));
    expect(r.blockers.map((b) => b.code)).toEqual(['ROTATION_PAYOUT_IN_FLIGHT']);
    const s3 = await seedDao({ officers: 1, daoType: 'merryGoRound', deployment: { chainId: CHAIN_ID, address: ethers.getAddress(wallet()) } });
    const sg3 = await signersFor(s3.daoId);
    r = await checkReadiness(s3.daoId, fakeChain({ signers: async () => sg3 }));
    // a rotation group is no longer refused outright: it is held until every member has a verified wallet
    expect(r.blockers.map((b) => b.code)).toEqual(['MEMBER_NO_WALLET']);
  });

  test('a rotation group goes live only with every member walleted and the ledger rotation finished', async () => {
    const s = await seedDao({ officers: 1, daoType: 'merryGoRound', deployment: { chainId: CHAIN_ID, address: ethers.getAddress(wallet()) } });
    const sg = await signersFor(s.daoId);
    const codes = async () => (await checkReadiness(s.daoId, fakeChain({ signers: async () => sg }))).blockers.map((b) => b.code).sort();
    // give every approved member a verified wallet
    const members = await db.select({ userId: daoMemberships.userId }).from(daoMemberships).where(eq(daoMemberships.daoId, s.daoId));
    for (const m of members) {
      const [u] = await db.select({ w: users.walletAddress }).from(users).where(eq(users.id, m.userId));
      if (!u.w) await db.update(users).set({ walletAddress: wallet(), walletVerifiedAt: new Date() } as any).where(eq(users.id, m.userId));
    }
    expect(await codes()).toEqual([]);

    await db.update(daos).set({ currentRotationCycle: 2, totalRotationCycles: 5 } as any).where(eq(daos.id, s.daoId));
    expect(await codes()).toEqual(['ROTATION_IN_PROGRESS']);
    await db.update(daos).set({ currentRotationCycle: 5 } as any).where(eq(daos.id, s.daoId));
    expect(await codes()).toEqual([]); // finished

    await db.update(users).set({ walletVerifiedAt: null } as any).where(eq(users.id, s.member));
    expect(await codes()).toEqual(['MEMBER_NO_WALLET']);
  });

  test('a ledger balance is a warning: the live treasury starts empty', async () => {
    const s = await seedDao({ officers: 1, deployment: { chainId: CHAIN_ID, address: ethers.getAddress(wallet()) } });
    const signers = await signersFor(s.daoId);
    await db.update(vaults).set({ balance: '250' } as any).where(eq(vaults.daoId, s.daoId));
    const r = await checkReadiness(s.daoId, fakeChain({ signers: async () => signers }));
    expect(r.ready).toBe(true);
    expect(r.warnings.map((w) => w.code)).toEqual(['OPENING_BALANCE']);
  });

  test('the DAO vote gate: officer only, right type, passed, this DAO, usable once, reusable after a cancel', async () => {
    const s = await seedDao({ officers: 1, deployment: { chainId: CHAIN_ID, address: ethers.getAddress(wallet()) } });
    const signers = await signersFor(s.daoId);
    const chain = fakeChain({ signers: async () => signers });
    const officer = s.officers[1];

    const vote = await seedVote(s.daoId, s.founder);
    await rejected(requestActivation({ daoId: s.daoId, userId: s.member, governanceProposalId: vote }, chain), 'NOT_AUTHORISED');
    await rejected(requestActivation({ daoId: s.daoId, userId: officer, governanceProposalId: await seedVote(s.daoId, s.founder, { type: 'general' }) }, chain), 'WRONG_VOTE_TYPE');
    await rejected(requestActivation({ daoId: s.daoId, userId: officer, governanceProposalId: await seedVote(s.daoId, s.founder, { status: 'active' }) }, chain), 'VOTE_NOT_PASSED');
    const other = await seedDao();
    await rejected(requestActivation({ daoId: s.daoId, userId: officer, governanceProposalId: await seedVote(other.daoId, other.founder) }, chain), 'VOTE_NOT_FOUND');

    const a = await requestActivation({ daoId: s.daoId, userId: officer, governanceProposalId: vote }, chain);
    expect(a.status).toBe('requested');
    await rejected(requestActivation({ daoId: s.daoId, userId: officer, governanceProposalId: vote }, chain), 'ALREADY_OPEN');
    await rejected(requestActivation({ daoId: s.daoId, userId: officer, governanceProposalId: await seedVote(s.daoId, s.founder) }, chain), 'ALREADY_OPEN');

    await cancelActivation({ activationId: a.id, daoId: s.daoId, userId: officer });
    const again = await requestActivation({ daoId: s.daoId, userId: officer, governanceProposalId: vote }, chain);
    expect(again.status).toBe('requested'); // a cancelled request frees the vote

    // A blocker stops the request itself.
    const p = await seedApprovedProposal(s.daoId, s.founder);
    await createWithdrawal({ daoId: s.daoId, proposalId: p.proposalId, recipient: 'r', amount: '5', currency: 'cUSD', createdBy: s.founder }, chain);
    await cancelActivation({ activationId: again.id, daoId: s.daoId, userId: officer });
    await rejected(requestActivation({ daoId: s.daoId, userId: officer, governanceProposalId: await seedVote(s.daoId, s.founder) }, chain), 'NOT_READY');
  });
});

// ---------------------------------------------------------------------------
describe.skipIf(!solc || !ganache)('going live on the real contract (local chain)', () => {
  let art: ReturnType<typeof compile>;
  let server: any;
  let rpc: ethers.JsonRpcProvider;
  let accounts: ethers.JsonRpcSigner[];
  let addr: string[];
  let stable: ethers.Contract;
  let factory: ethers.Contract;
  const sc = () => createEthersSignerChain();
  const ac = () => createEthersActivationChain();
  const wc = () => createEthersWithdrawalChain();
  const mine = async (n = 1) => { for (let i = 0; i < n; i++) await rpc.send('evm_mine', []); };
  const advance = async (s: number) => { await rpc.send('evm_increaseTime', [s]); await mine(); };

  async function deploy(name: string, ...args: any[]) {
    const c = await new ethers.ContractFactory(art[name].abi, art[name].bytecode, accounts[0]).deploy(...args);
    await c.waitForDeployment();
    return c;
  }

  /** A deployed 2-of-3 treasury still in ledger mode; signers are ganache accounts 1..3. */
  async function ledgerDao() {
    const key = `act-${uuidv4()}`;
    await (await factory.deployTreasury('Activation Chama', key, [addr[1], addr[2], addr[3]], ['A', 'B', 'C'], 2, 2)).wait();
    const treasuryAddr = ethers.getAddress(await factory.getTreasuryByDaoId(key));
    const t = new ethers.Contract(treasuryAddr, art.ChamaTreasury.abi, rpc);
    const signerUsers: string[] = [];
    for (const i of [1, 2, 3]) signerUsers.push(await seedUser(addr[i]));
    const s = await seedDao({ officers: 1, deployment: { chainId: CHAIN_ID, address: treasuryAddr } });
    for (const u of signerUsers) await db.insert(daoMemberships).values({ userId: u, daoId: s.daoId, role: 'elder', status: 'approved', isElder: true } as any);
    return { ...s, t, treasuryAddr, signerUsers };
  }
  type Dao = Awaited<ReturnType<typeof ledgerDao>>;
  const as = (d: Dao, i: number) => d.t.connect(accounts[i]) as ethers.Contract;

  async function signerSends(d: Dao, userIdx: number, action: string, params: Record<string, any>) {
    const prepared = await prepareSignerTx({ daoId: d.daoId, userId: d.signerUsers[userIdx], action, params }, sc());
    const tx = await accounts[userIdx + 1].sendTransaction({ to: prepared.to, data: prepared.data });
    await tx.wait();
    await recordSignerTx({ daoId: d.daoId, userId: d.signerUsers[userIdx], txHash: tx.hash }, sc());
    return tx.hash;
  }
  const actRow = async (id: string) => (await db.select().from(treasuryActivations).where(eq(treasuryActivations.id, id)))[0];

  beforeAll(async () => {
    process.env.CELO_RPC_URL = `http://127.0.0.1:${PORT}`;
    process.env.TREASURY_CONFIRMATIONS = '3';
    art = compile();
    server = ganache.server({ logging: { quiet: true }, chain: { hardfork: 'shanghai', chainId: CHAIN_ID }, wallet: { totalAccounts: 10, defaultBalance: 1000 } });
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

  test('ledger to live: blocked while a payout is open, then vote, signers, timelock, confirmation, cut-over', async () => {
    const d = await ledgerDao();
    const officer = d.officers[1];

    // 1. An approved payout is still waiting in the ledger: the switch is refused.
    const p = await seedApprovedProposal(d.daoId, d.founder);
    const w = await createWithdrawal({ daoId: d.daoId, proposalId: p.proposalId, recipient: '254700000001', amount: '30', currency: 'KES', createdBy: d.founder }, wc());
    expect(w.settlementMode).toBe('ledger');
    const vote = await seedVote(d.daoId, d.founder);
    await rejected(requestActivation({ daoId: d.daoId, userId: officer, governanceProposalId: vote }, ac()), 'NOT_READY');

    // 2. The payout is settled; now nothing is open.
    await settleLedger({ withdrawalId: w.id, daoId: d.daoId, userId: officer, evidenceType: 'manual', evidenceReference: `ACT-1-${Math.random().toString(36).slice(2, 8)}` });
    const act = await requestActivation({ daoId: d.daoId, userId: officer, governanceProposalId: vote }, ac());
    expect(act.status).toBe('requested');

    // 3. A signer gets an unsigned proposal for their own wallet. A non-signer does not.
    await rejected(prepareActivation({ activationId: act.id, daoId: d.daoId, userId: d.founder }, ac(), sc()), 'WALLET_NOT_VERIFIED');
    const prepared = await prepareActivation({ activationId: act.id, daoId: d.daoId, userId: d.signerUsers[0] }, ac(), sc());
    const decoded = new ethers.Interface(art.ChamaTreasury.abi).parseTransaction({ data: prepared.data })!;
    expect(decoded.name).toBe('proposeAdmin');
    expect(Number(decoded.args[0])).toBe(ACTIVATE_LIVE_ACTION);
    expect(decoded.args[6]).toBe(`mtaadao:activation:${act.id}`);

    // 4. The signers act from their own wallets; the platform only follows.
    const sendHash = await signerSends(d, 0, 'proposeAdmin', { action: ACTIVATE_LIVE_ACTION, text: `mtaadao:activation:${act.id}` });
    expect(sendHash).toBeTruthy();
    await refreshOpenActivations({ daoId: d.daoId, chain: ac() });
    let row = await actRow(act.id);
    expect(row.status).toBe('proposed');
    expect(row.onchainProposalId).not.toBeNull();

    await signerSends(d, 1, 'confirmProposal', { proposalId: row.onchainProposalId });
    await rejected(prepareSignerTx({ daoId: d.daoId, userId: d.signerUsers[2], action: 'executeProposal', params: { proposalId: row.onchainProposalId } }, sc()), 'WOULD_REVERT'); // timelock
    await advance(Number(await d.t.largeTransferDelay()) + 1);
    await signerSends(d, 2, 'executeProposal', { proposalId: row.onchainProposalId });

    // 5. Executed on chain but not deep enough: not reported as live yet.
    await refreshOpenActivations({ daoId: d.daoId, chain: ac() });
    expect((await actRow(act.id)).status).toBe('proposed');
    await mine(3);
    await refreshOpenActivations({ daoId: d.daoId, chain: ac() });
    row = await actRow(act.id);
    expect(row.status).toBe('activated');
    expect(row.activatedOutsidePlatform).toBe(false);
    expect(row.activationTxHash).not.toBeNull();
    expect(Number(await d.t.mode())).toBe(1);

    // 6. After the cut-over, new payouts settle on chain and the ledger refuses.
    const p2 = await seedApprovedProposal(d.daoId, d.founder);
    const w2 = await createWithdrawal({ daoId: d.daoId, proposalId: p2.proposalId, recipient: addr[7], amount: '4', currency: 'cUSD', createdBy: d.founder }, wc());
    expect(w2.settlementMode).toBe('onchain');
    await rejected(settleLedger({ withdrawalId: w.id, daoId: d.daoId, userId: officer, evidenceType: 'manual', evidenceReference: 'ACT-2' }), 'ALREADY_SETTLED');
    const readiness = await checkReadiness(d.daoId, ac());
    expect(readiness.blockers.map((b) => b.code)).toContain('ALREADY_LIVE');
  }, 180000);

  test('signers who switch the treasury without the platform: recorded, and open ledger payouts are flagged', async () => {
    const d = await ledgerDao();
    const officer = d.officers[1];
    const act = await requestActivation({ daoId: d.daoId, userId: officer, governanceProposalId: await seedVote(d.daoId, d.founder) }, ac());
    // A payout is approved after the request was made.
    const p = await seedApprovedProposal(d.daoId, d.founder);
    const w = await createWithdrawal({ daoId: d.daoId, proposalId: p.proposalId, recipient: '254700000002', amount: '10', currency: 'KES', createdBy: d.founder }, wc());

    // The quorum activates straight on the contract.
    const t1 = as(d, 1);
    const id = await t1.proposeAdmin.staticCall(ACTIVATE_LIVE_ACTION, ethers.ZeroAddress, ethers.ZeroAddress, 0, 0, 0, 'direct');
    await (await t1.proposeAdmin(ACTIVATE_LIVE_ACTION, ethers.ZeroAddress, ethers.ZeroAddress, 0, 0, 0, 'direct')).wait();
    await (await as(d, 2).confirmProposal(id)).wait();
    await advance(Number(await d.t.largeTransferDelay()) + 1);
    await (await as(d, 3).executeProposal(id)).wait();

    await refreshOpenActivations({ daoId: d.daoId, chain: ac() });
    const row = await actRow(act.id);
    expect(row.status).toBe('activated');
    expect(row.activatedOutsidePlatform).toBe(true);
    const [after] = await db.select().from(treasuryWithdrawals).where(eq(treasuryWithdrawals.id, w.id));
    expect(after.state).toBe('reconciliation_required');
    await rejected(settleLedger({ withdrawalId: w.id, daoId: d.daoId, userId: officer, evidenceType: 'manual', evidenceReference: 'OOB-1' }), 'LIVE_ACTIVATED');
  }, 180000);

  test('a cancelled chain proposal ends the attempt as failed and the vote can be used again', async () => {
    const d = await ledgerDao();
    const officer = d.officers[1];
    const vote = await seedVote(d.daoId, d.founder);
    const act = await requestActivation({ daoId: d.daoId, userId: officer, governanceProposalId: vote }, ac());
    await signerSends(d, 0, 'proposeAdmin', { action: ACTIVATE_LIVE_ACTION, text: `mtaadao:activation:${act.id}` });
    await refreshOpenActivations({ daoId: d.daoId, chain: ac() });
    const id = (await actRow(act.id)).onchainProposalId!;
    await signerSends(d, 0, 'cancelProposal', { proposalId: id });
    await refreshOpenActivations({ daoId: d.daoId, chain: ac() });
    const row = await actRow(act.id);
    expect(row.status).toBe('failed');
    expect(row.failureReason).toMatch(/Cancelled/);
    const retry = await requestActivation({ daoId: d.daoId, userId: officer, governanceProposalId: vote }, ac());
    expect(retry.status).toBe('requested');
  }, 180000);

  test('an unrelated admin proposal with a similar text is never linked to the activation', async () => {
    const d = await ledgerDao();
    const act = await requestActivation({ daoId: d.daoId, userId: d.officers[1], governanceProposalId: await seedVote(d.daoId, d.founder) }, ac());
    // A signer proposes a different admin action (a pause) under the activation's text.
    await signerSends(d, 0, 'proposeAdmin', { action: 6, a: 3600, text: `mtaadao:activation:${act.id}` });
    await refreshOpenActivations({ daoId: d.daoId, chain: ac() });
    expect((await actRow(act.id)).status).toBe('requested');
    expect((await actRow(act.id)).onchainProposalId).toBeNull();
  }, 120000);

  test('funding the live treasury: approve and deposit from the member wallet, verified and booked once', async () => {
    const d = await ledgerDao();
    const member = await seedUser(addr[8]);
    await db.insert(daoMemberships).values({ userId: member, daoId: d.daoId, role: 'member', status: 'approved' } as any);
    await rejected(prepareDeposit({ daoId: d.daoId, userId: member, amount: '5' }, ac()), 'NOT_LIVE');

    // Switch live directly on the contract (the platform flow is covered above).
    const t1 = as(d, 1);
    const id = await t1.proposeAdmin.staticCall(ACTIVATE_LIVE_ACTION, ethers.ZeroAddress, ethers.ZeroAddress, 0, 0, 0, '');
    await (await t1.proposeAdmin(ACTIVATE_LIVE_ACTION, ethers.ZeroAddress, ethers.ZeroAddress, 0, 0, 0, '')).wait();
    await (await as(d, 2).confirmProposal(id)).wait();
    await advance(Number(await d.t.largeTransferDelay()) + 1);
    await (await as(d, 3).executeProposal(id)).wait();

    await rejected(prepareDeposit({ daoId: d.daoId, userId: member, amount: '5' }, ac()), 'INSUFFICIENT_BALANCE');
    await (await stable.mint(addr[8], 100n * UNIT)).wait();
    await rejected(prepareDeposit({ daoId: d.daoId, userId: member, amount: '0' }, ac()), 'BAD_AMOUNT');

    const prep = await prepareDeposit({ daoId: d.daoId, userId: member, amount: '40' }, ac());
    expect(prep.transactions.map((t) => t.step)).toEqual(['approve', 'deposit']);
    expect(ethers.getAddress(prep.from)).toBe(ethers.getAddress(addr[8]));
    let depositHash = '';
    for (const t of prep.transactions) {
      const tx = await accounts[8].sendTransaction({ to: t.to, data: t.data });
      await tx.wait();
      depositHash = tx.hash;
    }
    // The deposit used the allowance up, so another one needs a new approval...
    expect((await prepareDeposit({ daoId: d.daoId, userId: member, amount: '10' }, ac())).transactions.map((t) => t.step)).toEqual(['approve', 'deposit']);
    // ...and with enough allowance already in place, only the deposit step is returned.
    await (await (stable.connect(accounts[8]) as ethers.Contract).approve(d.treasuryAddr, 50n * UNIT)).wait();
    expect((await prepareDeposit({ daoId: d.daoId, userId: member, amount: '10' }, ac())).transactions.map((t) => t.step)).toEqual(['deposit']);

    await rejected(recordDeposit({ daoId: d.daoId, userId: member, txHash: depositHash }, ac()), 'TOO_EARLY');
    await mine(3);
    const first = await recordDeposit({ daoId: d.daoId, userId: member, txHash: depositHash }, ac());
    expect(first).toMatchObject({ recorded: true, amount: '40.0' });
    const second = await recordDeposit({ daoId: d.daoId, userId: member, txHash: depositHash }, ac());
    expect(second.recorded).toBe(false);
    const vts = await db.select().from(vaultTransactions).where(eq(vaultTransactions.transactionHash, depositHash.toLowerCase()));
    expect(vts).toHaveLength(1);
    expect(vts[0].transactionType).toBe('deposit');
    expect(await stable.balanceOf(d.treasuryAddr)).toBeGreaterThan(0n);

    // Someone else cannot claim that deposit, and an unverified wallet cannot deposit.
    const other = await seedUser(addr[9]);
    await db.insert(daoMemberships).values({ userId: other, daoId: d.daoId, role: 'member', status: 'approved' } as any);
    await rejected(recordDeposit({ daoId: d.daoId, userId: other, txHash: depositHash }, ac()), 'NO_DEPOSIT');
    const noWallet = await seedUser(null);
    await db.insert(daoMemberships).values({ userId: noWallet, daoId: d.daoId, role: 'member', status: 'approved' } as any);
    await rejected(prepareDeposit({ daoId: d.daoId, userId: noWallet, amount: '1' }, ac()), 'WALLET_NOT_VERIFIED');
  }, 180000);
});

void detectOutOfBandActivation;
void refreshOpenWithdrawals;
void and;
void sql;
