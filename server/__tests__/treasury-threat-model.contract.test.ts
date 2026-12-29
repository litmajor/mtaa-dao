/**
 * Treasury threat model. These tests play the attacker against the real ChamaTreasury v2 contract
 * on an in-process EVM. They answer three questions: who can propose, who can authorize, and what
 * still limits the damage when the people or systems behind the quorum are compromised.
 *
 * Where the design only DELAYS an attacker, the test says so. Those tests record the real limit so
 * nobody mistakes a delay for a block.
 *
 * Needs `solc@0.8.24` and `ganache` (not project dependencies); see chama-treasury-v2.contract.test.ts.
 */
import { beforeAll, describe, expect, test } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { ethers } from 'ethers';

const ROOT = path.resolve(__dirname, '../..');
const extra = process.env.CONTRACT_TEST_MODULES;
const req = createRequire(extra ? path.join(extra, 'x.js') : import.meta.url);
let solc: any;
let ganache: any;
try {
  solc = req('solc');
  ganache = req('ganache');
} catch {
  /* tools not installed: suite skips */
}

const TEST_SOURCES = '';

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
  const input = {
    language: 'Solidity',
    sources,
    settings: {
      optimizer: { enabled: true, runs: 1 },
      viaIR: true,
      evmVersion: 'shanghai',
      outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } },
    },
  };
  const out = JSON.parse(solc.compile(JSON.stringify(input), { import: findImport }));
  const errors = (out.errors || []).filter((e: any) => e.severity === 'error');
  if (errors.length) throw new Error(errors.map((e: any) => e.formattedMessage).join('\n'));
  const artifacts: Record<string, { abi: any; bytecode: string }> = {};
  for (const f of Object.keys(out.contracts)) {
    for (const c of Object.keys(out.contracts[f])) {
      const o = out.contracts[f][c];
      if (o.evm?.bytecode?.object) artifacts[c] = { abi: o.abi, bytecode: '0x' + o.evm.bytecode.object };
    }
  }
  return artifacts;
}

const HOUR = 3600;
const DAY = 24 * HOUR;
const E18 = 10n ** 18n;
// ChamaTreasury enums
const AdminAction = { ADD_SIGNER: 0, REMOVE_SIGNER: 1, SWAP_SIGNER: 2, SET_THRESHOLD: 3, SET_TIMELOCKS: 4, ACTIVATE_LIVE: 5, SET_PAUSE: 6, SET_APPROVED_MODULE: 7, SET_SUBSCRIPTION: 8, SET_FAST_LANE: 9 };
const Status = { PENDING: 0, APPROVED: 1, EXECUTED: 2, CANCELLED: 3 };
const Z = ethers.ZeroAddress;


describe.skipIf(!solc || !ganache)('treasury threat model', () => {
  let art: ReturnType<typeof compile>;
  let provider: ethers.BrowserProvider;
  let raw: any;
  let accounts: ethers.JsonRpcSigner[];
  let addr: string[];

  // accounts: 0 platform/backend, 1-4 signers, 5 outsider, 6 fee collector, 7 legitimate payee,
  // 8 attacker payee, 9 spare (module / replacement signer)
  const A = () => accounts[1];
  const B = () => accounts[2];
  const C = () => accounts[3];
  const D = () => accounts[4];
  const BACKEND = () => accounts[0];
  const OUTSIDER = () => accounts[5];
  const LEGIT = 7;
  const ATTACKER = 8;

  async function deploy(name: string, ...args: any[]) {
    const f = new ethers.ContractFactory(art[name].abi, art[name].bytecode, accounts[0]);
    const c = await f.deploy(...args);
    await c.waitForDeployment();
    return c;
  }
  async function advance(seconds: number) {
    await raw.request({ method: 'evm_increaseTime', params: [seconds] });
    await raw.request({ method: 'evm_mine', params: [] });
  }

  let stable: ethers.Contract;
  let registry: ethers.Contract;
  let factory: ethers.Contract;
  let n = 0;

  async function newTreasury(opts: { signers?: number[]; threshold?: number } = {}) {
    const idx = opts.signers ?? [1, 2, 3];
    const id = `tm-${++n}-${Date.now()}`;
    await (await factory.deployTreasury('Threat Chama', id, idx.map((i) => addr[i]), idx.map((i) => `S${i}`), opts.threshold ?? 2, 2)).wait();
    return new ethers.Contract(await factory.getTreasuryByDaoId(id), art.ChamaTreasury.abi, accounts[0]);
  }
  const as = (t: ethers.Contract, who: ethers.JsonRpcSigner) => t.connect(who) as ethers.Contract;
  // Ganache gives no revert data on gas estimation, so expected reverts are checked with eth_call.
  const sc = (t: ethers.Contract, who: ethers.JsonRpcSigner): any =>
    new Proxy({}, { get: (_o, m: string) => (...a: any[]) => (t.connect(who) as any)[m].staticCall(...a) });
  const revertsWith = async (p: Promise<any>, name: string) => {
    await expect(p).rejects.toThrow(new RegExp(name));
  };

  async function propose(t: ethers.Contract, who: ethers.JsonRpcSigner, amount: bigint, to: number) {
    const c = as(t, who);
    const id = await c.proposeWithdrawal.staticCall(addr[to], amount, 0, 'r', 0, 0);
    await (await c.proposeWithdrawal(addr[to], amount, 0, 'r', 0, 0, { gasLimit: 900000 })).wait(); // explicit gas: see treasury-fast-lane test
    return id as bigint;
  }
  async function adminProposal(t: ethers.Contract, who: ethers.JsonRpcSigner, action: number, target = Z, target2 = Z, a = 0n, b = 0n, c = 0n) {
    const k = as(t, who);
    const id = await k.proposeAdmin.staticCall(action, target, target2, a, b, c, '');
    await (await k.proposeAdmin(action, target, target2, a, b, c, '', { gasLimit: 900000 })).wait();
    return id as bigint;
  }
  /** Move the chain clock just past a proposal's own timelock, whatever delay the contract chose for it. */
  async function advanceUntil(t: ethers.Contract, id: bigint) {
    const due = Number((await t.getProposal(id)).executableAfter);
    const now = (await provider.getBlock('latest'))!.timestamp;
    if (due >= now) await advance(due - now + 1);
  }
  /** An admin action passed by the named signers: proposer first, then confirmers, then the timelock. */
  async function passAdmin(t: ethers.Contract, signers: ethers.JsonRpcSigner[], action: number, target = Z, target2 = Z, a = 0n, b = 0n, c = 0n) {
    const id = await adminProposal(t, signers[0], action, target, target2, a, b, c);
    for (const s of signers.slice(1)) {
      if ((await t.getProposal(id)).status === BigInt(Status.APPROVED)) break;
      await (await as(t, s).confirmProposal(id)).wait();
    }
    await advanceUntil(t, id);
    await (await as(t, signers[0]).executeProposal(id)).wait();
    return id;
  }
  /** A treasury in live mode holding `amount`, funded by a member who is not a signer. */
  async function liveTreasury(amount = 1000n * E18, opts: { signers?: number[]; threshold?: number } = {}) {
    const t = await newTreasury(opts);
    await passAdmin(t, [A(), B()], AdminAction.ACTIVATE_LIVE);
    await (await (stable.connect(OUTSIDER()) as ethers.Contract).approve(await t.getAddress(), amount)).wait();
    await (await as(t, OUTSIDER()).deposit(amount)).wait();
    return t;
  }

  beforeAll(async () => {
    art = compile();
    raw = ganache.provider({
      logging: { quiet: true },
      chain: { hardfork: 'shanghai' },
      wallet: { totalAccounts: 10, defaultBalance: 1000 },
    });
    provider = new ethers.BrowserProvider(raw);
    accounts = await Promise.all([0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => provider.getSigner(i)));
    addr = await Promise.all(accounts.map((a) => a.getAddress()));

    stable = await deploy('MockERC20', 'cUSD', 'cUSD', 18);
    registry = await deploy('PlatformRegistry', addr[0], 30, addr[6]);
    const impl = await deploy('ChamaTreasury');
    factory = await deploy('ChamaTreasuryFactory', await stable.getAddress(), addr[0], await impl.getAddress());
    await (await factory.setRegistry(await registry.getAddress())).wait();
    for (const i of [1, 2, 3, 4, 5, 7]) await (await stable.mint(addr[i], 100000n * E18)).wait();
  }, 120000);

  const net = (amount: bigint) => amount - (amount * 30n) / 10000n; // the registry fee in this fixture

  // ---------------------------------------------------------------------------
  describe('who can propose, and who can authorize', () => {
    test('one compromised signer cannot move money; the two honest signers can kill the proposal', async () => {
      const t = await liveTreasury();
      const before = await stable.balanceOf(addr[ATTACKER]);
      const id = await propose(t, C(), 900n * E18, ATTACKER); // C's key is stolen
      await advance(DAY + 1);
      await revertsWith(sc(t, C()).executeProposal(id), 'InsufficientConfirmations');
      await (await as(t, A()).cancelProposal(id)).wait();
      expect((await t.getProposal(id)).status).toBe(BigInt(Status.PENDING)); // one vote is not a quorum
      await (await as(t, B()).cancelProposal(id)).wait();
      expect((await t.getProposal(id)).status).toBe(BigInt(Status.CANCELLED));
      expect(await stable.balanceOf(addr[ATTACKER])).toBe(before);
    });

    test('the backend and the platform account can neither authorize nor execute an approved withdrawal', async () => {
      const t = await liveTreasury();
      const id = await propose(t, A(), 100n * E18, LEGIT);
      await (await as(t, B()).confirmProposal(id)).wait();
      await advance(DAY + 1); // approved and matured: ready to go
      const before = await stable.balanceOf(addr[LEGIT]);
      for (const who of [BACKEND(), OUTSIDER()]) {
        await revertsWith(sc(t, who).executeProposal(id), 'NotSigner');
        await revertsWith(sc(t, who).confirmProposal(id), 'NotSigner');
        await revertsWith(sc(t, who).cancelProposal(id), 'NotSigner');
        await revertsWith(sc(t, who).proposeWithdrawal(addr[ATTACKER], E18, 0, 'r', 0, 0), 'NotSigner');
        await revertsWith(sc(t, who).proposeAdmin(AdminAction.SET_THRESHOLD, Z, Z, 3, 0, 0, ''), 'NotSigner');
        await revertsWith(sc(t, who).emergencyPause(), 'NotSigner');
      }
      expect(await stable.balanceOf(addr[LEGIT])).toBe(before);
    });

    test('an approved withdrawal pays exactly the approved recipient and amount, whoever executes it', async () => {
      const t = await liveTreasury();
      const id = await propose(t, A(), 100n * E18, LEGIT);
      const snapshot = await t.getProposal(id);
      await (await as(t, B()).confirmProposal(id)).wait();
      await (await as(t, B()).revokeConfirmation(id)).wait();
      await (await as(t, B()).confirmProposal(id)).wait();
      await advance(DAY + 1);
      const payee = await stable.balanceOf(addr[LEGIT]);
      const executor = await stable.balanceOf(addr[2]);
      const attackerBefore = await stable.balanceOf(addr[ATTACKER]);
      await (await as(t, C()).executeProposal(id)).wait(); // an unrelated signer pulls the trigger
      const done = await t.getProposal(id);
      expect(done.recipient).toBe(snapshot.recipient);
      expect(done.amount).toBe(snapshot.amount);
      expect((await stable.balanceOf(addr[LEGIT])) - payee).toBe(net(100n * E18));
      expect(await stable.balanceOf(addr[2])).toBe(executor);
      expect(await stable.balanceOf(addr[ATTACKER])).toBe(attackerBefore);
      await revertsWith(sc(t, A()).executeProposal(id), 'ProposalAlreadyExecuted'); // never twice
    });

    test('no function edits a proposal after it is created', () => {
      const fns = (art.ChamaTreasury.abi as any[]).filter((f) => f.type === 'function' && f.stateMutability !== 'view' && f.stateMutability !== 'pure').map((f) => f.name);
      const editors = fns.filter((f) => /^(set|update|edit|change|amend|modify)(Proposal|Recipient|Amount|Payee)/i.test(f));
      expect(editors).toEqual([]);
    });

    test('a malicious module the quorum approved still spends nothing without the full threshold, and can be revoked under pause', async () => {
      const t = await newTreasury();
      await passAdmin(t, [A(), B()], AdminAction.SET_APPROVED_MODULE, addr[9], Z, 1n);
      const m = as(t, accounts[9]);
      const id = await m.proposeWithdrawalByModule.staticCall(addr[ATTACKER], E18, 0, 'rotation', 0, 0);
      await (await m.proposeWithdrawalByModule(addr[ATTACKER], E18, 0, 'rotation', 0, 0)).wait();
      expect((await t.getProposal(id)).confirmations).toBe(0n); // the module cannot approve its own proposal
      await revertsWith(sc(t, accounts[9]).confirmProposal(id), 'NotSigner');
      await revertsWith(sc(t, accounts[9]).executeProposal(id), 'NotSigner');

      await (await as(t, C()).emergencyPause()).wait();
      await passAdmin(t, [A(), B()], AdminAction.SET_APPROVED_MODULE, addr[9], Z, 0n); // revocation works while paused
      await revertsWith(sc(t, accounts[9]).proposeWithdrawalByModule(addr[ATTACKER], E18, 0, 'again', 0, 0), 'NotSigner');
    });
  });

  // ---------------------------------------------------------------------------
  describe('when enough signers are compromised to satisfy the quorum', () => {
    test('KNOWN LIMIT: an honest minority can delay a compromised quorum, not stop it', async () => {
      const t = await liveTreasury(1000n * E18); // 2 of 3: A and B are compromised, C is honest
      const attackerBefore = await stable.balanceOf(addr[ATTACKER]);
      const id = await propose(t, A(), 900n * E18, ATTACKER);
      await (await as(t, B()).confirmProposal(id)).wait();
      expect((await t.getProposal(id)).status).toBe(BigInt(Status.APPROVED));

      await revertsWith(sc(t, B()).executeProposal(id), 'TimelockNotExpired'); // the timelock holds
      await (await as(t, C()).cancelProposal(id)).wait(); // C's one cancel vote is not a quorum
      expect((await t.getProposal(id)).status).toBe(BigInt(Status.APPROVED));

      await advance(DAY - HOUR);
      await (await as(t, C()).emergencyPause()).wait(); // C's only lever
      await advance(2 * HOUR); // the timelock has now passed, the pause is active
      await revertsWith(sc(t, A()).executeProposal(id), 'TreasuryPaused');
      await revertsWith(sc(t, C()).emergencyPause(), 'PauseNotAvailable'); // and it cannot be repeated at once

      await advance(DAY); // the pause ends by itself and the proposal is still inside its expiry window
      await (await as(t, A()).executeProposal(id)).wait();
      expect((await stable.balanceOf(addr[ATTACKER])) - attackerBefore).toBe(net(900n * E18));
    });

    test('KNOWN LIMIT: with the quorum compromised, the honest minority cannot recover control alone', async () => {
      const t = await newTreasury();
      const id = await adminProposal(t, C(), AdminAction.SWAP_SIGNER, addr[1], addr[9]); // evict compromised A
      await advance(DAY + 1);
      await revertsWith(sc(t, C()).executeProposal(id), 'InsufficientConfirmations');
      expect(await t.isSigner(addr[1])).toBe(true);
    });

    test('with an honest quorum, rotating a stolen signer kills what that signer started', async () => {
      const t = await liveTreasury(1000n * E18);
      const evil = await propose(t, C(), 900n * E18, ATTACKER); // C's key is stolen
      await passAdmin(t, [A(), B()], AdminAction.SWAP_SIGNER, addr[3], addr[9]);
      expect(await t.isSigner(addr[3])).toBe(false);
      await revertsWith(sc(t, A()).confirmProposal(evil), 'StaleProposal');
      await revertsWith(sc(t, A()).executeProposal(evil), 'StaleProposal');
      await revertsWith(sc(t, C()).executeProposal(evil), 'NotSigner');
    });

    test('KNOWN LIMIT: a compromised quorum can shrink the detection window to the 6 hour floor, after 3 public days, and no lower', async () => {
      const t = await liveTreasury(1000n * E18);
      const big = (10n ** 30n);
      const SIX = 6 * HOUR;
      await revertsWith(sc(t, A()).proposeAdmin(AdminAction.SET_TIMELOCKS, Z, Z, big, HOUR - 1, SIX, ''), 'InvalidDelay');
      await revertsWith(sc(t, A()).proposeAdmin(AdminAction.SET_TIMELOCKS, Z, Z, big, HOUR, SIX - 1, ''), 'InvalidDelay'); // the floor
      await passAdmin(t, [A(), B()], AdminAction.SET_TIMELOCKS, Z, Z, big, BigInt(HOUR), BigInt(SIX));
      const id = await propose(t, A(), 900n * E18, ATTACKER);
      const p = await t.getProposal(id);
      const mined = (await provider.getBlock('latest'))!.timestamp; // the proposal's own block
      expect(Number(p.executableAfter) - mined).toBe(SIX); // nothing faster than six hours remains for a large withdrawal
      // ...and getting there was public for at least the security delay.
      const loosen = await adminProposal(t, A(), AdminAction.SET_TIMELOCKS, Z, Z, big, BigInt(HOUR), BigInt(SIX));
      const lp = await t.getProposal(loosen);
      const lmined = (await provider.getBlock('latest'))!.timestamp;
      expect(Number(lp.executableAfter) - lmined).toBeGreaterThanOrEqual(3 * DAY);
    });
  });

  // ---------------------------------------------------------------------------
  describe('a proposal that looks valid but redirects funds', () => {
    test.each([
      ['the treasury itself', async (t: ethers.Contract) => t.getAddress()],
      ['the stablecoin contract', async () => stable.getAddress()],
    ])('refuses a withdrawal whose recipient is %s, where the funds would be unrecoverable', async (_name, pick) => {
      const t = await liveTreasury(100n * E18);
      const to = await (pick as any)(t);
      await revertsWith(sc(t, A()).proposeWithdrawal(to, E18, 0, 'r', 0, 0), 'InvalidRecipient');
    });

    test('the amountKES and reason fields are labels, not authority: the chain pays the token amount', async () => {
      const t = await liveTreasury(1000n * E18);
      const c = as(t, A());
      const id = await c.proposeWithdrawal.staticCall(addr[ATTACKER], 900n * E18, 5n, 'rent KES 5', 0, 0);
      await (await c.proposeWithdrawal(addr[ATTACKER], 900n * E18, 5n, 'rent KES 5', 0, 0)).wait();
      await (await as(t, B()).confirmProposal(id)).wait();
      await advance(DAY + 1);
      const before = await stable.balanceOf(addr[ATTACKER]);
      await (await as(t, A()).executeProposal(id)).wait();
      expect((await stable.balanceOf(addr[ATTACKER])) - before).toBe(net(900n * E18)); // not "5 KES"
      // The backend must therefore show and compare the on-chain recipient and amount, never the label.
    });
  });

  // ---------------------------------------------------------------------------
  describe('direct transfers and artificial deposits', () => {
    test('tokens sent straight to the treasury buy no shares and dilute nobody', async () => {
      const t = await newTreasury();
      await passAdmin(t, [A(), B()], AdminAction.ACTIVATE_LIVE);
      await (await (stable.connect(accounts[4]) as ethers.Contract).approve(await t.getAddress(), 100n * E18)).wait();
      await (await as(t, D()).deposit(100n * E18)).wait(); // D is a real member: 100% of the shares
      const shareBefore = await t.getMemberShareBps(addr[4]);
      expect(shareBefore).toBe(10000n);

      await (await (stable.connect(OUTSIDER()) as ethers.Contract).transfer(await t.getAddress(), 900n * E18)).wait();
      expect(await t.getMemberShareBps(addr[4])).toBe(shareBefore);
      expect(await t.getMemberShareBps(addr[5])).toBe(0n);
      const c = await t.getMemberContributions(addr[5]);
      expect(c.totalStable).toBe(0n);
      expect(c.shareBps).toBe(0n);
      expect(await t.getBalance()).toBeGreaterThanOrEqual(900n * E18); // the money is real, only the credit is not
    });
  });
});
