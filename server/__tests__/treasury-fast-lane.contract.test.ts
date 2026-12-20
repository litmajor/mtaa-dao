/**
 * Fast-lane budget. In live mode only a rolling daily amount may use the short delay; everything
 * else waits the long one, so many small proposals cannot add up to a fast drain.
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


describe.skipIf(!solc || !ganache)('treasury fast-lane budget', () => {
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
    await (await c.proposeWithdrawal(addr[to], amount, 0, 'r', 0, 0, { gasLimit: 900000 })).wait();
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

  /** Seconds between a proposal's creation block and the moment it may execute. */
  async function delayOf(t: ethers.Contract, id: bigint) {
    const p = await t.getProposal(id);
    const mined = (await provider.getBlock('latest'))!.timestamp;
    return Number(p.executableAfter) - mined;
  }
  const status = async (t: ethers.Contract) => {
    const [budget, available] = await t.fastLaneStatus();
    return { budget: budget as bigint, available: available as bigint };
  };

  describe('the budget bounds how much can move quickly', () => {
    test('the factory defaults are 150 tokens a day and 10% of the balance; the budget is the smaller', async () => {
      const t = await liveTreasury(1000n * E18);
      expect(await t.fastLaneCap()).toBe(150n * E18);
      expect(await t.fastLaneBps()).toBe(1000n);
      const bal = await stable.balanceOf(await t.getAddress()); // the deposit fee comes off the top
      expect((await status(t)).budget).toBe(bal / 10n); // 10% of ~997 is below the 150 cap
      const rich = await liveTreasury(5000n * E18);
      expect((await status(rich)).budget).toBe(150n * E18); // 10% of ~4985 would be ~498: the cap wins
    });

    test('thirty small proposals cannot all take the short delay: only the budget does', async () => {
      const t = await liveTreasury(1000n * E18);
      let fastCount = 0;
      let fastTotal = 0n;
      for (let i = 0; i < 30; i++) {
        const id = await propose(t, A(), 40n * E18, ATTACKER); // each is under the 50-token per-proposal limit
        const d = await delayOf(t, id);
        if (d <= HOUR) {
          fastCount++;
          fastTotal += 40n * E18;
        } else {
          expect(d).toBeGreaterThan(20 * HOUR); // everything else waits the long delay
        }
      }
      expect(fastCount).toBe(2); // ~99.7 available: 40 + 40 fit, the third does not
      expect(fastTotal).toBeLessThanOrEqual(100n * E18);
    });

    test('a proposal above the per-proposal limit is slow even when the budget has room', async () => {
      const t = await liveTreasury(5000n * E18); // budget 150
      const id = await propose(t, A(), 100n * E18, LEGIT); // limit is 50
      expect(await delayOf(t, id)).toBeGreaterThan(20 * HOUR);
      expect((await status(t)).available).toBe(150n * E18); // and it drew nothing
    });

    test('a fast withdrawal still needs the quorum and still pays the approved payee', async () => {
      const t = await liveTreasury(1000n * E18);
      const id = await propose(t, A(), 40n * E18, LEGIT);
      expect(await delayOf(t, id)).toBeLessThanOrEqual(HOUR);
      await advance(HOUR + 1);
      await revertsWith(sc(t, A()).executeProposal(id), 'InsufficientConfirmations');
      await (await as(t, B()).confirmProposal(id)).wait();
      const before = await stable.balanceOf(addr[LEGIT]);
      await (await as(t, C()).executeProposal(id)).wait();
      expect(await stable.balanceOf(addr[LEGIT])).toBe(before + net(40n * E18));
    });
  });

  describe('how the budget refills and gives back', () => {
    test('what was used drains over a day and is fully available again after it', async () => {
      const t = await liveTreasury(1000n * E18);
      const { budget } = await status(t);
      await propose(t, A(), 40n * E18, ATTACKER);
      await propose(t, A(), 40n * E18, ATTACKER);
      expect((await status(t)).available).toBeLessThanOrEqual(budget - 79n * E18);
      await advance(DAY / 2);
      const half = (await status(t)).available;
      const base = budget - 80n * E18;
      expect(half).toBeGreaterThanOrEqual(base + (budget * 49n) / 100n); // about half of the budget has drained
      expect(half).toBeLessThanOrEqual(base + (budget * 51n) / 100n);
      await advance(DAY / 2 + 1);
      expect((await status(t)).available).toBe(budget);
    });

    test('a cancelled proposal gives its budget back, so cancelling cannot be used to lock the lane', async () => {
      const t = await liveTreasury(1000n * E18);
      const { budget } = await status(t);
      const id = await propose(t, A(), 50n * E18, LEGIT);
      expect((await status(t)).available).toBeLessThanOrEqual(budget - 49n * E18);
      await (await as(t, A()).cancelProposal(id, { gasLimit: 900000 })).wait(); // the proposer cancels their own
      expect((await status(t)).available).toBe(budget);
      await revertsWith(sc(t, A()).cancelProposal(id), 'ProposalCancelledError'); // and it cannot be refunded twice
      expect((await status(t)).available).toBe(budget);
    });

    test('the budget shrinks as the balance falls, so a drained treasury cannot keep moving fast', async () => {
      const t = await liveTreasury(1000n * E18);
      expect((await status(t)).budget).toBe((await stable.balanceOf(await t.getAddress())) / 10n);
      // a slow, quorum-approved payout takes most of the balance
      const big = await propose(t, A(), 900n * E18, LEGIT);
      await (await as(t, B()).confirmProposal(big)).wait();
      await advanceUntil(t, big);
      await (await as(t, A()).executeProposal(big)).wait();
      const left = await stable.balanceOf(await t.getAddress());
      expect((await status(t)).budget).toBe(left / 10n);
      const small = await propose(t, A(), 40n * E18, LEGIT);
      expect(await delayOf(t, small)).toBeGreaterThan(20 * HOUR); // 40 is more than the ~9 now available
    });
  });

  describe('loosening the limits is slow and public', () => {
    test('SET_FAST_LANE and SET_TIMELOCKS wait at least the security delay; other changes keep the normal one', async () => {
      const t = await liveTreasury(1000n * E18);
      const lane = await adminProposal(t, A(), AdminAction.SET_FAST_LANE, Z, Z, 10n * E18, 500n);
      expect(await delayOf(t, lane)).toBeGreaterThanOrEqual(3 * DAY);
      const locks = await adminProposal(t, A(), AdminAction.SET_TIMELOCKS, Z, Z, 10n * E18, BigInt(HOUR), BigInt(DAY));
      expect(await delayOf(t, locks)).toBeGreaterThanOrEqual(3 * DAY);
      const other = await adminProposal(t, A(), AdminAction.SET_THRESHOLD, Z, Z, 2n);
      expect(await delayOf(t, other)).toBeLessThan(2 * DAY);
    });

    test('a passed SET_FAST_LANE changes the budget, and cannot exceed half the balance', async () => {
      const t = await liveTreasury(1000n * E18);
      await revertsWith(sc(t, A()).proposeAdmin(AdminAction.SET_FAST_LANE, Z, Z, 100n * E18, 5001, 0, ''), 'InvalidAdminAction');
      await passAdmin(t, [A(), B()], AdminAction.SET_FAST_LANE, Z, Z, 30n * E18, 500n);
      expect(await t.fastLaneCap()).toBe(30n * E18);
      expect((await status(t)).budget).toBe(30n * E18); // min(30, 5% of ~997 = ~49.9)
      await passAdmin(t, [A(), B()], AdminAction.SET_FAST_LANE, Z, Z, 0n, 0n); // a quorum can also switch the fast lane off
      expect((await status(t)).budget).toBe(0n);
      const id = await propose(t, A(), 10n * E18, LEGIT);
      expect(await delayOf(t, id)).toBeGreaterThan(20 * HOUR);
    });

    test('no single signer, the backend or an outsider can change the budget', async () => {
      const t = await liveTreasury(1000n * E18);
      for (const who of [BACKEND(), OUTSIDER()]) {
        await revertsWith(sc(t, who).proposeAdmin(AdminAction.SET_FAST_LANE, Z, Z, 10n ** 30n, 5000, 0, ''), 'NotSigner');
      }
      const id = await adminProposal(t, C(), AdminAction.SET_FAST_LANE, Z, Z, 10n ** 30n, 5000n); // one stolen key
      await advance(4 * DAY);
      await revertsWith(sc(t, C()).executeProposal(id), 'InsufficientConfirmations');
      expect(await t.fastLaneCap()).toBe(150n * E18);
    });
  });

  describe('gas does not depend on the clock', () => {
    // Gas limits are set explicitly in these tests: ganache's own estimate leaves too little headroom
    // behind a minimal proxy for code that makes an external call. Real nodes search for the limit.
    // A signer's wallet estimates gas in one block and the transaction lands in another. If the cost
    // changed with the block's second, a tight estimate would run out of gas. (Found by a flaky test.)
    const gasOf = async (txp: Promise<any>) => (await (await txp).wait()).gasUsed as bigint;

    test('a fast proposal costs the same whether it lands in the same second or thirty seconds later', async () => {
      const t = await liveTreasury(1000n * E18);
      await propose(t, A(), 10n * E18, LEGIT); // prime the slot so both below are updates, not first writes
      const k = as(t, A());
      const g1 = await gasOf(k.proposeWithdrawal(addr[LEGIT], 10n * E18, 0, 'r', 0, 0, { gasLimit: 900000 }));
      await advance(30);
      const g2 = await gasOf(k.proposeWithdrawal(addr[LEGIT], 10n * E18, 0, 'r', 0, 0, { gasLimit: 900000 }));
      expect(g2 > g1 ? g2 - g1 : g1 - g2).toBeLessThan(500n); // a clock-dependent write would swing by thousands
    });

    test('cancelling a fast proposal costs the same immediately or thirty seconds later', async () => {
      const t = await liveTreasury(1000n * E18);
      const k = as(t, A());
      const a = await propose(t, A(), 10n * E18, LEGIT);
      const g1 = await gasOf(k.cancelProposal(a, { gasLimit: 900000 }));
      const b = await propose(t, A(), 10n * E18, LEGIT);
      await advance(30);
      const g2 = await gasOf(k.cancelProposal(b, { gasLimit: 900000 }));
      expect(g2 > g1 ? g2 - g1 : g1 - g2).toBeLessThan(500n);
    });
  });

  describe('modes and deployment', () => {
    test('a treasury that is not yet live keeps the per-proposal behavior and draws no budget', async () => {
      const t = await newTreasury(); // ledger only
      const id = await propose(t, A(), 40n * E18, LEGIT);
      expect(await delayOf(t, id)).toBeLessThanOrEqual(HOUR);
      expect((await t.getProposal(id)).status).toBe(BigInt(Status.PENDING));
      expect(await t.fastLaneUsed()).toBe(0n);
    });

    test('a custom deployment carries its own budget, and a share above 50% is refused', async () => {
      const id = `fl-custom-${Date.now()}`;
      const names = ['a', 'b', 'c'];
      const signers = [addr[1], addr[2], addr[3]];
      await (await factory.deployTreasuryCustom('C', id, signers, names, 2, 2, 20n * E18, HOUR, 6n * BigInt(HOUR), 40n * E18, 2500)).wait();
      const t = new ethers.Contract(await factory.getTreasuryByDaoId(id), art.ChamaTreasury.abi, accounts[0]);
      expect(await t.fastLaneCap()).toBe(40n * E18);
      expect(await t.fastLaneBps()).toBe(2500n);
      await revertsWith(
        (factory.connect(accounts[0]) as any).deployTreasuryCustom.staticCall('C', `${id}-x`, signers, names, 2, 2, 20n * E18, HOUR, 6n * BigInt(HOUR), 40n * E18, 5001),
        'DeploymentFailed'
      );
    });
  });
});
