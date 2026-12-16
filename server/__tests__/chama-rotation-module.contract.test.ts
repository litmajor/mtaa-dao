/**
 * ChamaRotationModule behaviour tests against a real ChamaTreasury v2, run in an in-process EVM.
 *
 * Needs the npm packages `solc@0.8.24` and `ganache` (not project dependencies). Install them
 * anywhere and point CONTRACT_TEST_MODULES at that node_modules folder, for example:
 *   mkdir /tmp/ct && cd /tmp/ct && npm i solc@0.8.24 ganache@7.9.2
 *   CONTRACT_TEST_MODULES=/tmp/ct/node_modules npx vitest run server/__tests__/chama-rotation-module.contract.test.ts
 * The suite skips itself when they are not available.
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

const TEST_SOURCES = `
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract HostileRegistry {
    function feeBps() external pure returns (uint256) { return 5000; }
    function feeCollector() external view returns (address) { return address(this); }
    function strategyRegistry() external pure returns (address) { return address(0); }
    function apyCalculator() external pure returns (address) { return address(0); }
}
contract RevertingRegistry {
    function feeBps() external pure returns (uint256) { revert("down"); }
    function feeCollector() external pure returns (address) { revert("down"); }
    function strategyRegistry() external pure returns (address) { revert("down"); }
    function apyCalculator() external pure returns (address) { revert("down"); }
}
`;

function compile() {
  const files = ['contracts/ChamaRotationModule.sol', 'contracts/ChamaTreasury.sol', 'contracts/ChamaTreasuryFactory.sol', 'contracts/PlatformRegistry.sol', 'test/MockERC20.sol'];
  const sources: Record<string, { content: string }> = {};
  for (const f of files) sources[f] = { content: fs.readFileSync(path.join(ROOT, f), 'utf8') };
  sources['TestRegistries.sol'] = { content: TEST_SOURCES };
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
const AdminAction = { SWAP_SIGNER: 2, ACTIVATE_LIVE: 5, SET_APPROVED_MODULE: 7 };
const Status = { PENDING: 0, APPROVED: 1, EXECUTED: 2, CANCELLED: 3 };
const Z = ethers.ZeroAddress;

describe.skipIf(!solc || !ganache)('ChamaRotationModule', () => {
  let art: ReturnType<typeof compile>;
  let provider: ethers.BrowserProvider;
  let raw: any;
  let accounts: ethers.JsonRpcSigner[];
  let addr: string[];
  let stable: ethers.Contract;
  let registry: ethers.Contract;
  let factory: ethers.Contract;
  let mod: ethers.Contract;
  let n = 0;

  // accounts: 0 platform, 1-3 signers, 4 spare signer, 5/7/8/9 members who are not signers, 6 fee collector
  const A = () => accounts[1];
  const B = () => accounts[2];
  const C = () => accounts[3];
  const MEMBERS = [5, 7, 8, 9];
  const CONTRIB = 100n * E18; // net credit needed per cycle
  const gross = (net: bigint) => (net * 10000n + 9969n) / 9970n; // registry fee is 30 bps on deposits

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
  const as = (c: ethers.Contract, who: ethers.JsonRpcSigner) => c.connect(who) as ethers.Contract;
  const sc = (c: ethers.Contract, who: ethers.JsonRpcSigner): any =>
    new Proxy({}, { get: (_o, m: string) => (...a: any[]) => (c.connect(who) as any)[m].staticCall(...a) });
  const revertsWith = async (p: Promise<any>, name: string) => { await expect(p).rejects.toThrow(new RegExp(name)); };

  /** Run an admin proposal through A, B, C and the timelock. */
  async function runAdmin(t: ethers.Contract, action: number, target = Z, target2 = Z, a = 0n) {
    const id = await as(t, A()).proposeAdmin.staticCall(action, target, target2, a, 0, 0, '');
    await (await as(t, A()).proposeAdmin(action, target, target2, a, 0, 0, '')).wait();
    for (const who of [B(), C()]) {
      if ((await t.getProposal(id)).status === BigInt(Status.APPROVED)) break;
      await (await as(t, who).confirmProposal(id)).wait();
    }
    await advance(Number(await t.largeTransferDelay()) + 1);
    await (await as(t, A()).executeProposal(id)).wait();
  }

  /** A live treasury with the module approved by its signers. */
  async function liveTreasury(opts: { approve?: boolean; live?: boolean } = {}) {
    const id = `rot-${++n}-${Date.now()}`;
    await (await factory.deployTreasury('Rot Chama', id, [addr[1], addr[2], addr[3]], ['A', 'B', 'C'], 2, 2)).wait();
    const t = new ethers.Contract(await factory.getTreasuryByDaoId(id), art.ChamaTreasury.abi, accounts[0]);
    if (opts.live !== false) await runAdmin(t, AdminAction.ACTIVATE_LIVE);
    if (opts.approve !== false && opts.live !== false) await runAdmin(t, AdminAction.SET_APPROVED_MODULE, await mod.getAddress(), Z, 1n);
    return t;
  }

  async function deposit(t: ethers.Contract, who: number, net = CONTRIB) {
    const amount = gross(net);
    await (await as(stable, accounts[who]).approve(await t.getAddress(), amount)).wait();
    await (await as(t, accounts[who]).deposit(amount)).wait();
  }

  const setup = (order: number[], over: Partial<{ contribution: bigint; minimumBps: number; cycleSeconds: number; startAt: number }> = {}) => ({
    order: order.map((i) => addr[i]),
    contribution: over.contribution ?? CONTRIB,
    minimumBps: over.minimumBps ?? 7500,
    cycleSeconds: over.cycleSeconds ?? 7 * DAY,
    startAt: over.startAt ?? 0,
  });

  /** Signers A and B start a rotation (threshold 2). */
  async function start(t: ethers.Contract, order = MEMBERS, over = {}) {
    const ta = await t.getAddress();
    const id = await as(mod, A()).proposeSetup.staticCall(ta, setup(order, over));
    await (await as(mod, A()).proposeSetup(ta, setup(order, over))).wait();
    await (await as(mod, B()).confirmAction(id)).wait();
    return id as bigint;
  }

  /** Every listed member deposits and claims for the current cycle. */
  async function payCycle(t: ethers.Contract, who: number[]) {
    const ta = await t.getAddress();
    for (const i of who) {
      await deposit(t, i);
      await (await as(mod, accounts[0]).claimContribution(ta, addr[i])).wait();
    }
  }

  /** Signers confirm the module's payout proposal, wait out the timelock, execute. */
  async function settlePayout(t: ethers.Contract, proposalId: bigint) {
    for (const who of [A(), B(), C()]) {
      if ((await t.getProposal(proposalId)).status === BigInt(Status.APPROVED)) break;
      if (!(await t.hasConfirmed(proposalId, await who.getAddress()))) await (await as(t, who).confirmProposal(proposalId)).wait();
    }
    await advance(Number(await t.largeTransferDelay()) + 1);
    await (await as(t, A()).executeProposal(proposalId)).wait();
  }

  async function request(t: ethers.Contract) {
    const ta = await t.getAddress();
    const id = await as(mod, accounts[0]).requestPayout.staticCall(ta);
    await (await as(mod, accounts[0]).requestPayout(ta)).wait();
    return id as bigint;
  }

  beforeAll(async () => {
    art = compile();
    raw = ganache.provider({ logging: { quiet: true }, chain: { hardfork: 'shanghai' }, wallet: { totalAccounts: 10, defaultBalance: 1000 } });
    provider = new ethers.BrowserProvider(raw);
    accounts = await Promise.all([0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => provider.getSigner(i)));
    addr = await Promise.all(accounts.map((a) => a.getAddress()));
    stable = await deploy('MockERC20', 'cUSD', 'cUSD', 18);
    registry = await deploy('PlatformRegistry', addr[0], 30, addr[6]);
    const impl = await deploy('ChamaTreasury');
    factory = await deploy('ChamaTreasuryFactory', await stable.getAddress(), addr[0], await impl.getAddress());
    await (await factory.setRegistry(await registry.getAddress())).wait();
    mod = await deploy('ChamaRotationModule');
    for (const i of [1, 2, 3, 4, 5, 7, 8, 9]) await (await stable.mint(addr[i], 100000n * E18)).wait();
  }, 120000);

  // -------------------------------------------------------------------------
  describe('who controls it', () => {
    test('nobody owns the module: no owner, no admin entry points', () => {
      for (const name of ['owner', 'transferOwnership', 'renounceOwnership', 'updateMemberAddress', 'swapRotationPositions', 'recordContribution', 'distributeToRecipient', 'pauseModule']) {
        expect(mod.interface.getFunction(name), name).toBeNull();
      }
    });

    test('the platform account cannot start, replace, cancel or confirm anything', async () => {
      const t = await liveTreasury();
      const ta = await t.getAddress();
      await revertsWith(sc(mod, accounts[0]).proposeSetup(ta, setup(MEMBERS)), 'NotSigner');
      await start(t);
      await revertsWith(sc(mod, accounts[0]).proposeCancel(ta), 'NotSigner');
      await revertsWith(sc(mod, accounts[0]).proposeReplaceMember(ta, addr[5], addr[4]), 'NotSigner');
    });

    test('one signer alone cannot start a rotation; the threshold does', async () => {
      const t = await liveTreasury();
      const ta = await t.getAddress();
      await (await as(mod, A()).proposeSetup(ta, setup(MEMBERS))).wait();
      expect((await mod.rotations(ta)).active).toBe(false);
      await (await as(mod, B()).confirmAction(1n + (await mod.actionCount()) - 1n)).wait();
      expect((await mod.rotations(ta)).active).toBe(true);
    });

    test('it will not start on a ledger-only treasury, or one that has not approved the module', async () => {
      const ledger = await liveTreasury({ live: false });
      const id1 = await as(mod, A()).proposeSetup.staticCall(await ledger.getAddress(), setup(MEMBERS));
      await (await as(mod, A()).proposeSetup(await ledger.getAddress(), setup(MEMBERS))).wait();
      await revertsWith(sc(mod, B()).confirmAction(id1), 'NotLive');

      const unapproved = await liveTreasury({ approve: false });
      const id2 = await as(mod, A()).proposeSetup.staticCall(await unapproved.getAddress(), setup(MEMBERS));
      await (await as(mod, A()).proposeSetup(await unapproved.getAddress(), setup(MEMBERS))).wait();
      await revertsWith(sc(mod, B()).confirmAction(id2), 'ModuleNotApproved');
    });

    test('a setup is checked: members, duplicates, participation, cycle length', async () => {
      const t = await liveTreasury();
      const ta = await t.getAddress();
      await revertsWith(sc(mod, A()).proposeSetup(ta, setup([5])), 'InvalidSetup');
      await revertsWith(sc(mod, A()).proposeSetup(ta, setup([5, 5, 7])), 'InvalidSetup');
      await revertsWith(sc(mod, A()).proposeSetup(ta, setup(MEMBERS, { minimumBps: 4000 })), 'InvalidSetup');
      await revertsWith(sc(mod, A()).proposeSetup(ta, setup(MEMBERS, { cycleSeconds: HOUR })), 'InvalidSetup');
      await revertsWith(sc(mod, A()).proposeSetup(ta, setup(MEMBERS, { contribution: 0n })), 'InvalidSetup');
    });

    test('a pending setup goes stale when the signers change', async () => {
      const t = await liveTreasury();
      const ta = await t.getAddress();
      const id = await as(mod, A()).proposeSetup.staticCall(ta, setup(MEMBERS));
      await (await as(mod, A()).proposeSetup(ta, setup(MEMBERS))).wait();
      await runAdmin(t, AdminAction.SWAP_SIGNER, addr[3], addr[4]);
      await revertsWith(sc(mod, B()).confirmAction(id), 'ActionStale');
    });
  });

  // -------------------------------------------------------------------------
  describe('contributions come from real deposits', () => {
    test('no deposit, no claim; deposits made before the rotation do not count; one claim per cycle', async () => {
      const t = await liveTreasury();
      const ta = await t.getAddress();
      await deposit(t, 5, 500n * E18); // before the rotation starts
      await start(t);
      await revertsWith(sc(mod, accounts[0]).claimContribution(ta, addr[5]), 'NothingToClaim');
      await revertsWith(sc(mod, accounts[0]).claimContribution(ta, addr[4]), 'NotAMember');
      await deposit(t, 5);
      expect(await mod.creditOf(ta, addr[5])).toBeGreaterThanOrEqual(CONTRIB);
      await (await as(mod, accounts[0]).claimContribution(ta, addr[5])).wait();
      expect(await mod.hasPaid(ta, 1n, addr[5])).toBe(true);
      expect(await mod.pool(ta, 1n)).toBe(CONTRIB);
      await revertsWith(sc(mod, accounts[0]).claimContribution(ta, addr[5]), 'AlreadyPaid');
    });

    test('paying ahead carries credit into the next cycle', async () => {
      const t = await liveTreasury();
      const ta = await t.getAddress();
      await start(t);
      await deposit(t, 5, 2n * CONTRIB);
      await (await as(mod, accounts[0]).claimContribution(ta, addr[5])).wait();
      expect(await mod.creditOf(ta, addr[5])).toBeGreaterThanOrEqual(CONTRIB);
    });
  });

  // -------------------------------------------------------------------------
  describe('a full rotation', () => {
    test('every cycle: members pay, signers approve the payout, the recipient is paid, the rotation completes', async () => {
      const t = await liveTreasury();
      const ta = await t.getAddress();
      await start(t, [5, 7, 8]);
      for (let cycle = 1; cycle <= 3; cycle++) {
        await payCycle(t, [5, 7, 8]);
        const recipient = [5, 7, 8][cycle - 1];
        const before = await stable.balanceOf(addr[recipient]);
        const id = await request(t);
        // the module can only propose: nothing moves until the signers act
        expect(await stable.balanceOf(addr[recipient])).toBe(before);
        const p = await t.getProposal(id);
        expect(p.recipient).toBe(addr[recipient]);
        expect(p.amount).toBe(3n * CONTRIB);
        expect(p.proposedBy).toBe(await mod.getAddress());
        await settlePayout(t, id);
        expect(await stable.balanceOf(addr[recipient])).toBeGreaterThan(before);
        expect(await mod.distributed(ta, BigInt(cycle))).toBe(true);
      }
      const r = await mod.rotations(ta);
      expect(r.active).toBe(false);
      expect(r.completed).toBe(true);
      for (const i of [5, 7, 8]) expect(await mod.missedCount(ta, addr[i])).toBe(0n);
    });

    test('a payout cannot be requested twice, or before enough have paid', async () => {
      const t = await liveTreasury();
      const ta = await t.getAddress();
      await start(t, MEMBERS);
      await revertsWith(sc(mod, accounts[0]).requestPayout(ta), 'InsufficientParticipation');
      await payCycle(t, MEMBERS);
      await request(t);
      await revertsWith(sc(mod, accounts[0]).requestPayout(ta), 'PayoutPending');
      // and the cycle is closed to late claims so the pool cannot change under the proposal
      await revertsWith(sc(mod, accounts[0]).claimContribution(ta, addr[5]), 'CycleClosed');
    });
  });

  // -------------------------------------------------------------------------
  describe('missing contributions', () => {
    test('enough paid: after the cycle ends the recipient is paid what was collected and the miss is recorded', async () => {
      const t = await liveTreasury();
      const ta = await t.getAddress();
      await start(t, MEMBERS, { minimumBps: 7500 });
      await payCycle(t, [5, 7, 8]); // 3 of 4
      await revertsWith(sc(mod, accounts[0]).requestPayout(ta), 'CycleNotOver');
      await advance(7 * DAY + 1);
      const id = await request(t);
      expect((await t.getProposal(id)).amount).toBe(3n * CONTRIB); // the recipient gets less, not nothing
      await settlePayout(t, id);
      expect(await mod.missedCount(ta, addr[9])).toBe(1n);
      expect(await mod.missedCount(ta, addr[5])).toBe(0n);
      expect((await mod.rotations(ta)).currentCycle).toBe(2n);
    });

    test('too few paid: no payout however long it waits', async () => {
      const t = await liveTreasury();
      const ta = await t.getAddress();
      await start(t, MEMBERS, { minimumBps: 7500 });
      await payCycle(t, [5, 7]); // 2 of 4
      await advance(8 * DAY);
      await revertsWith(sc(mod, accounts[0]).requestPayout(ta), 'InsufficientParticipation');
    });

    test('misses add up across cycles', async () => {
      const t = await liveTreasury();
      const ta = await t.getAddress();
      await start(t, MEMBERS, { minimumBps: 7500 });
      for (let c = 1; c <= 2; c++) {
        await payCycle(t, [5, 7, 8]);
        await advance(7 * DAY + 1);
        await settlePayout(t, await request(t));
      }
      expect(await mod.missedCount(ta, addr[9])).toBe(2n);
    });
  });

  // -------------------------------------------------------------------------
  describe('when the signers do not approve', () => {
    test('a cancelled proposal can be released and requested again; a live one cannot', async () => {
      const t = await liveTreasury();
      const ta = await t.getAddress();
      await start(t, MEMBERS);
      await payCycle(t, MEMBERS);
      const id = await request(t);
      await revertsWith(sc(mod, accounts[0]).releasePayout(ta, 1n), 'PayoutStillLive');
      await (await as(t, A()).cancelProposal(id)).wait(); // the proposer is the module, so signers vote to cancel
      await (await as(t, B()).cancelProposal(id)).wait();
      expect((await t.getProposal(id)).status).toBe(BigInt(Status.CANCELLED));
      await (await as(mod, accounts[0]).releasePayout(ta, 1n)).wait();
      const again = await request(t);
      expect(again).not.toBe(id);
      await settlePayout(t, again);
      expect(await mod.distributed(ta, 1n)).toBe(true);
    });

    test('syncing a payout that has not executed does nothing', async () => {
      const t = await liveTreasury();
      const ta = await t.getAddress();
      await start(t, MEMBERS);
      await payCycle(t, MEMBERS);
      await request(t);
      await revertsWith(sc(mod, accounts[0]).syncPayout(ta, 1n), 'NotDistributed');
    });
  });

  // -------------------------------------------------------------------------
  describe('lost wallets and cancellation', () => {
    test('a quorum replaces a future member; the new wallet starts with no credit; the old one is out', async () => {
      const t = await liveTreasury();
      const ta = await t.getAddress();
      await start(t, MEMBERS);
      const id = await as(mod, A()).proposeReplaceMember.staticCall(ta, addr[9], addr[4]);
      await (await as(mod, A()).proposeReplaceMember(ta, addr[9], addr[4])).wait();
      expect(await mod.positionOf(ta, addr[9])).toBe(4n); // not yet: one signer is below the threshold
      await (await as(mod, B()).confirmAction(id)).wait();
      expect(await mod.positionOf(ta, addr[9])).toBe(0n);
      expect(await mod.positionOf(ta, addr[4])).toBe(4n);
      await revertsWith(sc(mod, accounts[0]).claimContribution(ta, addr[9]), 'NotAMember');
      expect((await mod.getOrder(ta))[3]).toBe(addr[4]);
    });

    test('a member whose payout was already requested, or paid, cannot be replaced', async () => {
      const t = await liveTreasury();
      const ta = await t.getAddress();
      await start(t, MEMBERS);
      await payCycle(t, MEMBERS);
      await request(t); // cycle 1 recipient is addr[5]
      const id = await as(mod, A()).proposeReplaceMember.staticCall(ta, addr[5], addr[4]);
      await (await as(mod, A()).proposeReplaceMember(ta, addr[5], addr[4])).wait();
      await revertsWith(sc(mod, B()).confirmAction(id), 'InvalidReplacement');
    });

    test('a quorum can cancel; nothing can be claimed afterwards', async () => {
      const t = await liveTreasury();
      const ta = await t.getAddress();
      await start(t, MEMBERS);
      const id = await as(mod, A()).proposeCancel.staticCall(ta);
      await (await as(mod, A()).proposeCancel(ta)).wait();
      await (await as(mod, B()).confirmAction(id)).wait();
      expect((await mod.rotations(ta)).active).toBe(false);
      await deposit(t, 5);
      await revertsWith(sc(mod, accounts[0]).claimContribution(ta, addr[5]), 'NotActive');
    });

    test('a new rotation can start after a finished one, and old misses are remembered', async () => {
      const t = await liveTreasury();
      const ta = await t.getAddress();
      await start(t, [5, 7, 8], { minimumBps: 5000 });
      for (let c = 1; c <= 3; c++) {
        await payCycle(t, c === 1 ? [5, 7] : [5, 7, 8]);
        if (c === 1) await advance(7 * DAY + 1);
        await settlePayout(t, await request(t));
      }
      expect(await mod.missedCount(ta, addr[8])).toBe(1n);
      await start(t, [5, 7, 8]);
      expect((await mod.rotations(ta)).currentCycle).toBe(1n);
      expect(await mod.pool(ta, 1n)).toBe(0n);
      expect(await mod.missedCount(ta, addr[8])).toBe(1n);
    });
  });
});
