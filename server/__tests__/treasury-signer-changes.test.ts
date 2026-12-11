/**
 * Signer replacement and recovery: the rules, the DAO vote that must name the change, signer health,
 * and a lost-wallet swap on the real contract (local chain) with the signers sending from their own wallets.
 */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { ethers } from 'ethers';
import { v4 as uuidv4 } from 'uuid';
import { eq } from 'drizzle-orm';
import { db } from '../db';
import { daoMemberships, daoTreasuryDeployments, proposals, treasurySignerChanges, users, wallets } from '../../shared/schema';
import {
  GOVERNANCE_PROPOSAL_TYPE,
  applyChange,
  cancelChange,
  detectSignerDrift,
  prepareChange,
  refreshSignerChanges,
  requestChange,
  rosterProblem,
  signerHealth,
  syncChange,
  type RequestInput,
} from '../services/treasurySignerChangeService';
import { createEthersActivationChain, type ActivationChain } from '../services/treasuryActivationService';
import { createEthersSignerChain, prepareSignerTx, recordSignerTx } from '../services/treasurySignerService';
import { compile, ganache, seedDao, seedUser, solc, wallet } from './helpers/treasuryTestKit';

const PORT = 20545 + Math.floor(Math.random() * 1000);
const CHAIN_ID = 42220;
const cs = (a: string) => ethers.getAddress(a);

const rejected = async (p: Promise<unknown>, code: string) => {
  const err = await p.then(() => null, (e) => e);
  expect(err, 'expected a rejection').toBeTruthy();
  expect((err as any).code).toBe(code);
};

async function seedVote(daoId: string, proposer: string, named: Record<string, unknown> | null, over: Partial<{ type: string; status: string }> = {}) {
  const id = uuidv4();
  await db.insert(proposals).values({
    id, title: 'Change signers', description: 'd', proposer, proposerId: proposer, userId: proposer, daoId,
    status: over.status ?? 'passed', proposalType: over.type ?? GOVERNANCE_PROPOSAL_TYPE, voteEndTime: new Date(),
    executionData: named ? { signerChange: named } : null,
  } as any);
  return id;
}

async function elder(daoId: string, address?: string) {
  const u = await seedUser(address ?? cs(wallet()));
  await db.insert(daoMemberships).values({ userId: u, daoId, role: 'elder', status: 'approved', isElder: true } as any);
  return u;
}

// ---------------------------------------------------------------------------
describe('the signer rules (pure)', () => {
  const [a, b, c, d, e] = [1, 2, 3, 4, 5].map(() => cs(wallet()));
  const three = { signers: [a, b, c], threshold: 2 };

  test('the roster must stay between 3 and 10 with the threshold below the signer count', () => {
    expect(rosterProblem(three)).toBeNull();
    expect(rosterProblem({ signers: [a, b], threshold: 2 })).toMatch(/at least 3/);
    expect(rosterProblem({ signers: [a, b, c], threshold: 3 })).toMatch(/below the signer count/);
    expect(rosterProblem({ signers: [a, b, c], threshold: 1 })).toMatch(/at least 2/);
    expect(rosterProblem({ signers: Array.from({ length: 11 }, () => cs(wallet())), threshold: 2 })).toMatch(/at most 10/);
  });

  test('swap keeps the size, add can always widen the margin, remove and threshold are bounded', () => {
    expect((applyChange(three, { kind: 'swap', oldAddress: c, newAddress: d }) as any).after.signers).toEqual([a, b, d]);
    expect((applyChange(three, { kind: 'add', newAddress: d }) as any).after.signers.length).toBe(4);
    expect(applyChange(three, { kind: 'remove', oldAddress: c })).toHaveProperty('problem'); // would leave two
    expect(applyChange(three, { kind: 'threshold', newThreshold: 3 })).toHaveProperty('problem'); // equals the count
    const four = { signers: [a, b, c, d], threshold: 3 };
    expect(applyChange(four, { kind: 'remove', oldAddress: d })).toHaveProperty('problem'); // 3 of 3 left
    expect((applyChange(four, { kind: 'threshold', newThreshold: 2 }) as any).after.threshold).toBe(2);
    const five = { signers: [a, b, c, d, e], threshold: 3 };
    expect((applyChange(five, { kind: 'remove', oldAddress: e }) as any).after.signers.length).toBe(4);
    // unknown or duplicate wallets
    expect(applyChange(three, { kind: 'swap', oldAddress: d, newAddress: e })).toHaveProperty('problem');
    expect(applyChange(three, { kind: 'swap', oldAddress: c, newAddress: a })).toHaveProperty('problem');
    expect(applyChange(three, { kind: 'add', newAddress: a })).toHaveProperty('problem');
  });
});

// ---------------------------------------------------------------------------
describe('requests, the vote that names the change, and signer health (database, fake chain)', () => {
  const fake = (signers: string[], threshold = 2): ActivationChain => ({
    chainId: async () => CHAIN_ID,
    treasuryMode: async () => 'ledger_only',
    signers: async () => signers,
    threshold: async () => threshold,
    stablecoin: async () => { throw new Error('not used'); },
    readProposal: async () => { throw new Error('not used'); },
    findExecution: async () => { throw new Error('not used'); },
    getReceipt: async () => { throw new Error('not used'); },
    blockNumber: async () => { throw new Error('not used'); },
    tokenBalance: async () => { throw new Error('not used'); },
    allowance: async () => { throw new Error('not used'); },
  });

  async function group() {
    const s = await seedDao({ officers: 1, deployment: { chainId: CHAIN_ID, address: cs(wallet()) } });
    const addrs = [cs(wallet()), cs(wallet()), cs(wallet())];
    const signerUsers: string[] = [];
    for (const a of addrs) signerUsers.push(await elder(s.daoId, a));
    return { ...s, addrs, signerUsers, officer: s.officers[1] };
  }
  const base = (g: Awaited<ReturnType<typeof group>>, over: Partial<RequestInput> = {}): RequestInput => ({
    daoId: g.daoId, userId: g.officer, kind: 'swap', reason: 'lost_wallet', governanceProposalId: '', oldAddress: g.addrs[2], ...over,
  });

  test('a swap needs a passed vote of the right type that names exactly this change', async () => {
    const g = await group();
    const fresh = await elder(g.daoId);
    const named = { kind: 'swap', oldAddress: g.addrs[2], newUserId: fresh };
    const chain = fake(g.addrs);
    const req = (vote: string, over: Partial<RequestInput> = {}) =>
      requestChange({ ...base(g, { governanceProposalId: vote, newUserId: fresh, ...over }) }, chain);

    await rejected(req(await seedVote(g.daoId, g.founder, named, { type: 'general' })), 'WRONG_VOTE_TYPE');
    await rejected(req(await seedVote(g.daoId, g.founder, named, { status: 'active' })), 'VOTE_NOT_PASSED');
    await rejected(req(await seedVote(g.daoId, g.founder, null)), 'VOTE_DOES_NOT_MATCH'); // names nothing
    await rejected(req(await seedVote(g.daoId, g.founder, { kind: 'remove', oldAddress: g.addrs[2] })), 'VOTE_DOES_NOT_MATCH');
    await rejected(req(await seedVote(g.daoId, g.founder, { ...named, oldAddress: g.addrs[0] })), 'VOTE_DOES_NOT_MATCH'); // other signer
    await rejected(req(await seedVote(g.daoId, g.founder, { ...named, newUserId: await elder(g.daoId) })), 'VOTE_DOES_NOT_MATCH'); // other person
    await rejected(requestChange({ ...base(g, { governanceProposalId: await seedVote(g.daoId, g.founder, named), newUserId: fresh, userId: g.member }) }, chain), 'NOT_AUTHORISED');

    const vote = await seedVote(g.daoId, g.founder, named);
    const row = await req(vote);
    expect(row.status).toBe('requested');
    expect(row.newAddress).toBeTruthy();
    expect(row.signersAfter).toContain(row.newAddress);
    expect(row.signersAfter).not.toContain(g.addrs[2]);
    expect(row.thresholdAfter).toBe(2);
  });

  test('one open change per DAO, a vote is used once, and a cancelled change frees its vote', async () => {
    const g = await group();
    const fresh = await elder(g.daoId);
    const named = { kind: 'swap', oldAddress: g.addrs[2], newUserId: fresh };
    const chain = fake(g.addrs);
    const vote = await seedVote(g.daoId, g.founder, named);
    const first = await requestChange(base(g, { governanceProposalId: vote, newUserId: fresh }), chain);
    await rejected(requestChange(base(g, { governanceProposalId: vote, newUserId: fresh }), chain), 'ALREADY_OPEN');
    const other = await seedVote(g.daoId, g.founder, named);
    await rejected(requestChange(base(g, { governanceProposalId: other, newUserId: fresh }), chain), 'ALREADY_OPEN');
    expect((await cancelChange({ changeId: first.id, daoId: g.daoId, userId: g.officer })).status).toBe('cancelled');
    const retry = await requestChange(base(g, { governanceProposalId: vote, newUserId: fresh }), chain);
    expect(retry.status).toBe('requested');
  });

  test('the new signer must be an elder with a verified wallet, and the result must be a valid roster', async () => {
    const g = await group();
    const chain = fake(g.addrs);
    const plain = await seedUser(cs(wallet()));
    await db.insert(daoMemberships).values({ userId: plain, daoId: g.daoId, role: 'member', status: 'approved' } as any);
    const unverified = await seedUser(null);
    await db.insert(daoMemberships).values({ userId: unverified, daoId: g.daoId, role: 'elder', status: 'approved', isElder: true } as any);
    const outsider = await seedUser(cs(wallet()));
    for (const [who, code] of [[plain, 'SIGNER_NOT_ELDER'], [unverified, 'WALLET_NOT_VERIFIED'], [outsider, 'SIGNER_NOT_ELDER']] as const) {
      const vote = await seedVote(g.daoId, g.founder, { kind: 'swap', oldAddress: g.addrs[2], newUserId: who });
      await rejected(requestChange(base(g, { governanceProposalId: vote, newUserId: who }), chain), code);
    }
    // removing one of three, or a threshold equal to the count, is refused with the reason
    const rm = await seedVote(g.daoId, g.founder, { kind: 'remove', oldAddress: g.addrs[2] });
    await rejected(requestChange(base(g, { kind: 'remove', governanceProposalId: rm }), chain), 'NOT_ALLOWED');
    const th = await seedVote(g.daoId, g.founder, { kind: 'threshold', newThreshold: 3 });
    await rejected(requestChange({ daoId: g.daoId, userId: g.officer, kind: 'threshold', reason: 'safety', governanceProposalId: th, newThreshold: 3 }, chain), 'NOT_ALLOWED');
    // adding a fourth is fine, and it is what makes a later threshold of 3 possible
    const newbie = await elder(g.daoId);
    const add = await seedVote(g.daoId, g.founder, { kind: 'add', newUserId: newbie });
    const row = await requestChange({ daoId: g.daoId, userId: g.officer, kind: 'add', reason: 'safety', governanceProposalId: add, newUserId: newbie }, chain);
    expect(row.signersAfter!.length).toBe(4);
  });

  test('health names who left, retired a wallet, lost their owner or went quiet, and whether the quorum is at risk', async () => {
    const g = await group();
    // all fine: signers just logged in
    await db.update(users).set({ lastLoginAt: new Date() } as any).where(eq(users.id, g.signerUsers[0]));
    await db.update(users).set({ lastLoginAt: new Date() } as any).where(eq(users.id, g.signerUsers[1]));
    await db.update(users).set({ lastLoginAt: new Date() } as any).where(eq(users.id, g.signerUsers[2]));
    let h = await signerHealth(g.daoId, fake(g.addrs));
    expect(h.status).toBe('ok');
    expect(h.tolerance).toBe(1);
    // the screen lists every signer with the person behind the wallet
    expect(h.roster.map((r) => r.address.toLowerCase()).sort()).toEqual(g.addrs.map((a: string) => a.toLowerCase()).sort());
    expect(h.roster.every((r) => r.userId && r.name)).toBe(true);

    // one signer left the DAO: critical, but 2 of 3 can still sign
    await db.update(daoMemberships).set({ status: 'rejected' } as any).where(eq(daoMemberships.userId, g.signerUsers[2]));
    h = await signerHealth(g.daoId, fake(g.addrs));
    expect(h.findings.map((f) => f.code)).toEqual(['LEFT_DAO']);
    expect(h.status).toBe('attention');

    // a second one has gone quiet: not proof of loss, but the quorum now depends on them
    await db.update(users).set({ lastLoginAt: new Date(Date.now() - 200 * 86_400_000) } as any).where(eq(users.id, g.signerUsers[1]));
    h = await signerHealth(g.daoId, fake(g.addrs));
    expect(h.findings.map((f) => f.code).sort()).toEqual(['INACTIVE', 'LEFT_DAO']);
    expect(h.status).toBe('fragile');

    // a third address belongs to nobody any more: fewer than 2 reachable
    const stranger = cs(wallet());
    h = await signerHealth(g.daoId, fake([g.addrs[0], g.addrs[1], stranger]));
    expect(h.findings.find((f) => f.signer === stranger)?.code).toBe('NO_VERIFIED_OWNER');
    await db.update(daoMemberships).set({ status: 'rejected' } as any).where(eq(daoMemberships.userId, g.signerUsers[0]));
    h = await signerHealth(g.daoId, fake([g.addrs[0], g.addrs[1], stranger]));
    expect(h.status).toBe('stuck_risk');
    expect(h.summary).toMatch(/cannot override/);
  });

  test('a retired wallet is a lost-wallet finding, and eligible elders are offered as replacements', async () => {
    const g = await group();
    const owner = g.signerUsers[2];
    // the owner re-linked another wallet and retired the old one
    await db.update(users).set({ walletAddress: cs(wallet()) } as any).where(eq(users.id, owner));
    await db.insert(wallets).values({ userId: owner, address: g.addrs[2], isActive: false, currency: 'cUSD', chainId: CHAIN_ID } as any).catch(async () => {
      await db.insert(wallets).values({ userId: owner, address: g.addrs[2], isActive: false } as any);
    });
    const spare = await elder(g.daoId);
    const h = await signerHealth(g.daoId, fake(g.addrs));
    const f = h.findings.find((x) => x.signer === g.addrs[2])!;
    expect(f.code).toBe('WALLET_RETIRED');
    expect(f.userId).toBe(owner);
    expect(h.replacements.some((r) => r.userId === spare)).toBe(true);
    expect(h.replacements.some((r) => g.addrs.includes(r.address))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
describe.skipIf(!solc || !ganache)('a lost wallet, replaced on the real contract (local chain)', () => {
  let art: ReturnType<typeof compile>;
  let server: any;
  let rpc: ethers.JsonRpcProvider;
  let accounts: ethers.JsonRpcSigner[];
  let addr: string[];
  let factory: ethers.Contract;
  const sc = () => createEthersSignerChain();
  const ac = () => createEthersActivationChain();
  const mine = async (n = 1) => { for (let i = 0; i < n; i++) await rpc.send('evm_mine', []); };
  const advance = async (s: number) => { await rpc.send('evm_increaseTime', [s]); await mine(); };

  async function deploy(name: string, ...args: any[]) {
    const c = await new ethers.ContractFactory(art[name].abi, art[name].bytecode, accounts[0]).deploy(...args);
    await c.waitForDeployment();
    return c;
  }

  /** A deployed 2-of-3 treasury; signers are ganache accounts 1..3 and 4 is a spare elder. */
  async function dao() {
    const key = `chg-${uuidv4()}`;
    await (await factory.deployTreasury('Signer Chama', key, [addr[1], addr[2], addr[3]], ['A', 'B', 'C'], 2, 2)).wait();
    const treasuryAddr = cs(await factory.getTreasuryByDaoId(key));
    const t = new ethers.Contract(treasuryAddr, art.ChamaTreasury.abi, rpc);
    const s = await seedDao({ officers: 1, deployment: { chainId: CHAIN_ID, address: treasuryAddr } });
    const signerUsers: string[] = [];
    for (const i of [1, 2, 3]) {
      const u = await seedUser(addr[i]);
      await db.insert(daoMemberships).values({ userId: u, daoId: s.daoId, role: 'elder', status: 'approved', isElder: true } as any);
      signerUsers.push(u);
    }
    await db.update(daoTreasuryDeployments).set({
      expectedSigners: [1, 2, 3].map((i, k) => ({ address: addr[i], name: 'ABC'[k] })),
    } as any).where(eq(daoTreasuryDeployments.daoId, s.daoId));
    return { ...s, t, treasuryAddr, signerUsers, officer: s.officers[1] };
  }
  type Dao = Awaited<ReturnType<typeof dao>>;
  const as = (d: Dao, i: number) => d.t.connect(accounts[i]) as ethers.Contract;

  async function signerSends(d: Dao, userIdx: number, action: string, params: Record<string, any>) {
    const prepared = await prepareSignerTx({ daoId: d.daoId, userId: d.signerUsers[userIdx], action, params }, sc());
    const tx = await accounts[userIdx + 1].sendTransaction({ to: prepared.to, data: prepared.data });
    await tx.wait();
    await recordSignerTx({ daoId: d.daoId, userId: d.signerUsers[userIdx], txHash: tx.hash }, sc());
  }
  const row = async (id: string) => (await db.select().from(treasurySignerChanges).where(eq(treasurySignerChanges.id, id)))[0];
  const roster = async (daoId: string) =>
    (await db.select().from(daoTreasuryDeployments).where(eq(daoTreasuryDeployments.daoId, daoId)))[0];

  beforeAll(async () => {
    process.env.CELO_RPC_URL = `http://127.0.0.1:${PORT}`;
    process.env.TREASURY_CONFIRMATIONS = '3';
    art = compile();
    server = ganache.server({ logging: { quiet: true }, chain: { hardfork: 'shanghai', chainId: CHAIN_ID }, wallet: { totalAccounts: 10, defaultBalance: 1000 } });
    await server.listen(PORT);
    rpc = new ethers.JsonRpcProvider(process.env.CELO_RPC_URL, undefined, { staticNetwork: ethers.Network.from(CHAIN_ID) });
    accounts = await Promise.all([0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => rpc.getSigner(i)));
    addr = await Promise.all(accounts.map((a) => a.getAddress()));
    const stable = await deploy('MockERC20', 'cUSD', 'cUSD', 18);
    const registry = await deploy('PlatformRegistry', addr[0], 30, addr[6]);
    const impl = await deploy('ChamaTreasury');
    factory = await deploy('ChamaTreasuryFactory', await stable.getAddress(), addr[0], await impl.getAddress());
    await (await (factory as any).setRegistry(await registry.getAddress())).wait();
  }, 240000);

  afterAll(async () => {
    rpc?.destroy();
    await server?.close();
  });

  test('swap a lost wallet: vote, signers confirm from their own wallets, timelock, chain confirms, roster follows', async () => {
    const d = await dao();
    const spare = await seedUser(addr[4]);
    await db.insert(daoMemberships).values({ userId: spare, daoId: d.daoId, role: 'elder', status: 'approved', isElder: true } as any);

    const vote = await seedVote(d.daoId, d.founder, { kind: 'swap', oldAddress: addr[3], newUserId: spare });
    const change = await requestChange({ daoId: d.daoId, userId: d.officer, kind: 'swap', reason: 'lost_wallet', governanceProposalId: vote, oldAddress: addr[3], newUserId: spare }, ac());
    expect(change.signersAfter).toContain(addr[4]);

    // The lost wallet's owner cannot be the proposer; a current signer is. The platform signs nothing.
    await rejected(prepareChange({ changeId: change.id, daoId: d.daoId, userId: spare }, ac(), sc()), 'NOT_A_SIGNER');
    const prepared = await prepareChange({ changeId: change.id, daoId: d.daoId, userId: d.signerUsers[0] }, ac(), sc());
    const decoded = new ethers.Interface(art.ChamaTreasury.abi).parseTransaction({ data: prepared.data })!;
    expect(decoded.name).toBe('proposeAdmin');
    expect(Number(decoded.args[0])).toBe(2); // SWAP_SIGNER
    expect(decoded.args[1]).toBe(addr[3]);
    expect(decoded.args[2]).toBe(addr[4]);

    await signerSends(d, 0, 'proposeAdmin', { action: 2, target: addr[3], target2: addr[4], text: change.signerName });
    await refreshSignerChanges({ chain: ac() });
    let r = await row(change.id);
    expect(r.status).toBe('proposed');
    expect(r.onchainProposalId).not.toBeNull();

    await signerSends(d, 1, 'confirmProposal', { proposalId: r.onchainProposalId });
    await advance(Number(await d.t.largeTransferDelay()) + 1);
    await signerSends(d, 0, 'executeProposal', { proposalId: r.onchainProposalId });

    // executed, not yet deep: the roster has not moved in the database
    await refreshSignerChanges({ chain: ac() });
    expect((await row(change.id)).status).toBe('proposed');
    expect(((await roster(d.daoId)).expectedSigners as any[]).map((s) => s.address)).toContain(addr[3]);

    await mine(3);
    await refreshSignerChanges({ chain: ac() });
    r = await row(change.id);
    expect(r.status).toBe('executed');
    expect(r.executedOutsidePlatform).toBe(false);
    expect(r.executionTxHash).not.toBeNull();

    expect(await d.t.isSigner(addr[3])).toBe(false);
    expect(await d.t.isSigner(addr[4])).toBe(true);
    const dep = await roster(d.daoId);
    expect((dep.expectedSigners as any[]).map((s) => s.address).sort()).toEqual([addr[1], addr[2], addr[4]].sort());
    expect(dep.totalSigners).toBe(3);
    expect(dep.requiredSignatures).toBe(2);
    expect((await detectSignerDrift(d.daoId, ac())).drift).toBe(false);
  }, 240000);

  test('signers can change the set without the platform: the chain wins and it is recorded', async () => {
    const d = await dao();
    const run = async (...args: any[]) => {
      const id = await (async () => { const n = await d.t.proposalCount(); await (await as(d, 1).proposeAdmin(...args)).wait(); return n; })();
      await (await as(d, 2).confirmProposal(id)).wait();
      await advance(Number(await d.t.largeTransferDelay()) + 1);
      await (await as(d, 1).executeProposal(id)).wait();
    };
    await run(0 /* ADD_SIGNER */, addr[5], ethers.ZeroAddress, 0, 0, 0, 'Eve');
    const res = await detectSignerDrift(d.daoId, ac());
    expect(res).toEqual({ drift: true, adopted: true });
    const changes = await db.select().from(treasurySignerChanges).where(eq(treasurySignerChanges.daoId, d.daoId));
    expect(changes.length).toBe(1);
    expect(changes[0].executedOutsidePlatform).toBe(true);
    expect(changes[0].kind).toBe('add');
    expect((await roster(d.daoId)).totalSigners).toBe(4);
    // looking again changes nothing
    expect(await detectSignerDrift(d.daoId, ac())).toEqual({ drift: false, adopted: false });
  }, 240000);

  test('a request goes stale when the signers change the set another way, and cannot be prepared', async () => {
    const d = await dao();
    const spare = await seedUser(addr[4]);
    await db.insert(daoMemberships).values({ userId: spare, daoId: d.daoId, role: 'elder', status: 'approved', isElder: true } as any);
    const vote = await seedVote(d.daoId, d.founder, { kind: 'swap', oldAddress: addr[3], newUserId: spare });
    const change = await requestChange({ daoId: d.daoId, userId: d.officer, kind: 'swap', reason: 'lost_wallet', governanceProposalId: vote, oldAddress: addr[3], newUserId: spare }, ac());

    // the signers add a fourth signer directly
    const id = await d.t.proposalCount();
    await (await as(d, 1).proposeAdmin(0, addr[5], ethers.ZeroAddress, 0, 0, 0, 'Eve')).wait();
    await (await as(d, 2).confirmProposal(id)).wait();
    await advance(Number(await d.t.largeTransferDelay()) + 1);
    await (await as(d, 1).executeProposal(id)).wait();

    await rejected(prepareChange({ changeId: change.id, daoId: d.daoId, userId: d.signerUsers[0] }, ac(), sc()), 'STALE');
    expect((await row(change.id)).status).toBe('stale');
    expect((await syncChange(change.id, ac())).status).toBe('stale');
  }, 240000);

  test('the threshold can be raised only after a signer is added', async () => {
    const d = await dao();
    const vote3 = await seedVote(d.daoId, d.founder, { kind: 'threshold', newThreshold: 3 });
    await rejected(requestChange({ daoId: d.daoId, userId: d.officer, kind: 'threshold', reason: 'safety', governanceProposalId: vote3, newThreshold: 3 }, ac()), 'NOT_ALLOWED');
    // the contract agrees: it would revert
    await expect(as(d, 1).proposeAdmin.staticCall(3, ethers.ZeroAddress, ethers.ZeroAddress, 3, 0, 0, '')).rejects.toBeTruthy();
  }, 120000);
});
