/**
 * ChamaTreasury v2 behaviour tests, run against an in-process EVM.
 *
 * Needs the npm packages `solc@0.8.24` and `ganache` (not project dependencies). Install them
 * anywhere and point CONTRACT_TEST_MODULES at that node_modules folder, for example:
 *   mkdir /tmp/ct && cd /tmp/ct && npm i solc@0.8.24 ganache@7.9.2
 *   CONTRACT_TEST_MODULES=/tmp/ct/node_modules npx vitest run server/__tests__/chama-treasury-v2.contract.test.ts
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
  const files = ['contracts/ChamaTreasury.sol', 'contracts/ChamaTreasuryFactory.sol', 'contracts/PlatformRegistry.sol', 'test/MockERC20.sol'];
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
// ChamaTreasury enums
const AdminAction = { ADD_SIGNER: 0, REMOVE_SIGNER: 1, SWAP_SIGNER: 2, SET_THRESHOLD: 3, SET_TIMELOCKS: 4, ACTIVATE_LIVE: 5, SET_PAUSE: 6, SET_APPROVED_MODULE: 7, SET_SUBSCRIPTION: 8 };
const Status = { PENDING: 0, APPROVED: 1, EXECUTED: 2, CANCELLED: 3 };
const Z = ethers.ZeroAddress;

describe.skipIf(!solc || !ganache)('ChamaTreasury v2', () => {
  let art: ReturnType<typeof compile>;
  let provider: ethers.BrowserProvider;
  let raw: any;
  let accounts: ethers.JsonRpcSigner[];
  let addr: string[];

  // accounts: 0 platform/deployer, 1-4 signers, 5 outsider, 6 collector, 7 recipient, 8 extra
  const A = () => accounts[1];
  const B = () => accounts[2];
  const C = () => accounts[3];
  const D = () => accounts[4];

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

  async function newTreasury(opts: { signers?: number[]; threshold?: number; registryAddr?: string } = {}) {
    const idx = opts.signers ?? [1, 2, 3];
    const id = `dao-${++n}-${Date.now()}`;
    if (opts.registryAddr) await (await factory.setRegistry(opts.registryAddr)).wait();
    const tx = await factory.deployTreasury(
      'Test Chama', id, idx.map((i) => addr[i]), idx.map((i) => `S${i}`), opts.threshold ?? 2, 2 /* SAVINGS: free */
    );
    await tx.wait();
    const t = new ethers.Contract(await factory.getTreasuryByDaoId(id), art.ChamaTreasury.abi, accounts[0]);
    if (opts.registryAddr) await (await factory.setRegistry(await registry.getAddress())).wait();
    return t;
  }

  const as = (t: ethers.Contract, who: ethers.JsonRpcSigner) => t.connect(who) as ethers.Contract;
  // Ganache gives no revert data on gas estimation, so expected reverts are checked with eth_call.
  const sc = (t: ethers.Contract, who: ethers.JsonRpcSigner): any =>
    new Proxy({}, { get: (_o, m: string) => (...a: any[]) => (t.connect(who) as any)[m].staticCall(...a) });

  async function propose(t: ethers.Contract, who: ethers.JsonRpcSigner, amount = 10n * E18, to = 7) {
    const c = as(t, who);
    const id = await c.proposeWithdrawal.staticCall(addr[to], amount, 0, 'r', 0, 0);
    await (await c.proposeWithdrawal(addr[to], amount, 0, 'r', 0, 0)).wait();
    return id as bigint;
  }

  async function admin(t: ethers.Contract, who: ethers.JsonRpcSigner, action: number, target = Z, target2 = Z, a = 0n, b = 0n, c = 0n, text = '') {
    const k = as(t, who);
    const id = await k.proposeAdmin.staticCall(action, target, target2, a, b, c, text);
    await (await k.proposeAdmin(action, target, target2, a, b, c, text)).wait();
    return id as bigint;
  }

  /** Propose by A, confirm by the other signers until approved, wait out the timelock, execute by A. */
  async function runAdmin(t: ethers.Contract, action: number, target = Z, target2 = Z, a = 0n, b = 0n, c = 0n, text = '') {
    const id = await admin(t, A(), action, target, target2, a, b, c, text);
    for (const who of [B(), C(), D()]) {
      if ((await t.getProposal(id)).status === BigInt(Status.APPROVED)) break;
      if (await t.isSigner(await who.getAddress())) await (await as(t, who).confirmProposal(id)).wait();
    }
    await advance(Number(await t.largeTransferDelay()) + 1);
    await (await as(t, A()).executeProposal(id)).wait();
    return id;
  }

  const revertsWith = async (p: Promise<any>, name: string) => {
    await expect(p).rejects.toThrow(new RegExp(name));
  };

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

  // -------------------------------------------------------------------------
  describe('deployment and authority', () => {
    test('the clone has no deployer role and cannot be initialized again', async () => {
      const t = await newTreasury();
      expect(t.interface.getFunction('deployer')).toBeNull();
      expect(t.interface.getFunction('activateLiveVault')).toBeNull();
      expect(t.interface.getFunction('setProtocolFeeBps')).toBeNull();
      const params = { chamaName: 'x', daoId: 'y', signers: [addr[1], addr[2], addr[3]], signerNames: ['a', 'b', 'c'], threshold: 2, stablecoin: await stable.getAddress(), registry: await registry.getAddress(), smallTransferLimit: 0, smallTransferDelay: HOUR, largeTransferDelay: DAY, fastLaneCap: 0, fastLaneBps: 0 };
      await expect((t as any).initialize.staticCall(params)).rejects.toThrow(/InvalidInitialization/);
    });

    test('the platform account that deployed it has no power over it', async () => {
      const t = await newTreasury();
      await revertsWith(sc(t, accounts[0]).proposeAdmin(AdminAction.SET_THRESHOLD, Z, Z, 3, 0, 0, ''), 'NotSigner');
      await revertsWith(sc(t, accounts[0]).emergencyPause(), 'NotSigner');
      await revertsWith(sc(t, accounts[0]).proposeWithdrawal(addr[7], E18, 0, 'r', 0, 0), 'NotSigner');
    });

    test('the factory needs 3 or more signers, an authorized deployer and a registry', async () => {
      await expect((factory as any).deployTreasury.staticCall('c', `two-${Date.now()}`, [addr[1], addr[2]], ['a', 'b'], 2, 2)).rejects.toThrow(/InvalidSignerConfig/);
      await expect(
        (factory.connect(accounts[5]) as any).deployTreasury.staticCall('c', `x-${Date.now()}`, [addr[1], addr[2], addr[3]], ['a', 'b', 'c'], 2, 2)
      ).rejects.toThrow(/NotAuthorizedDeployer/);
    });

    test('the registry refuses a fee above the cap', async () => {
      await revertsWith((registry as any).setFee.staticCall(101, addr[6]), 'FeeTooHigh');
    });
  });

  // -------------------------------------------------------------------------
  describe('approvals', () => {
    test('the proposal counts as the first approval; 2 of 3 is the proposer plus one', async () => {
      const t = await newTreasury();
      const id = await propose(t, A());
      expect(await t.hasConfirmed(id, addr[1])).toBe(true);
      let p = await t.getProposal(id);
      expect(p.confirmations).toBe(1n);
      expect(p.status).toBe(BigInt(Status.PENDING));

      await (await as(t, B()).confirmProposal(id)).wait();
      p = await t.getProposal(id);
      expect(p.confirmations).toBe(2n);
      expect(p.status).toBe(BigInt(Status.APPROVED));
      const meta = await t.getProposalMeta(id);
      expect(meta.required).toBe(2n);
    });

    test('a proposer cannot execute alone and cannot approve twice', async () => {
      const t = await newTreasury();
      const id = await propose(t, A());
      await advance(2 * DAY);
      await revertsWith(sc(t, A()).executeProposal(id), 'InsufficientConfirmations');
      await revertsWith(sc(t, A()).confirmProposal(id), 'AlreadyConfirmed');
    });

    test('3 of 4 needs three distinct approvals', async () => {
      const t = await newTreasury({ signers: [1, 2, 3, 4], threshold: 3 });
      const id = await propose(t, A());
      await (await as(t, B()).confirmProposal(id)).wait();
      expect((await t.getProposal(id)).status).toBe(BigInt(Status.PENDING));
      await (await as(t, C()).confirmProposal(id)).wait();
      expect((await t.getProposal(id)).status).toBe(BigInt(Status.APPROVED));
    });

    test('the timelock is enforced, and a revoked approval drops the proposal back to pending', async () => {
      const t = await newTreasury();
      const id = await propose(t, A());
      await (await as(t, B()).confirmProposal(id)).wait();
      await revertsWith(sc(t, A()).executeProposal(id), 'TimelockNotExpired');
      await (await as(t, B()).revokeConfirmation(id)).wait();
      expect((await t.getProposal(id)).status).toBe(BigInt(Status.PENDING));
      await (await as(t, B()).confirmProposal(id)).wait();
      await advance(HOUR + 1);
      await (await as(t, A()).executeProposal(id)).wait();
      expect((await t.getProposal(id)).status).toBe(BigInt(Status.EXECUTED));
      await revertsWith(sc(t, A()).executeProposal(id), 'ProposalAlreadyExecuted');
    });

    test('proposals expire', async () => {
      const t = await newTreasury();
      const id = await propose(t, A());
      await (await as(t, B()).confirmProposal(id)).wait();
      await advance(HOUR + 8 * DAY);
      await revertsWith(sc(t, A()).executeProposal(id), 'ProposalExpired');
      expect((await t.getProposalMeta(id)).expired).toBe(true);
    });

    test('an outsider can do nothing', async () => {
      const t = await newTreasury();
      const id = await propose(t, A());
      const o = sc(t, accounts[5]);
      await revertsWith(o.confirmProposal(id), 'NotSigner');
      await revertsWith(o.executeProposal(id), 'NotSigner');
      await revertsWith(o.cancelProposal(id), 'NotSigner');
    });
  });

  // -------------------------------------------------------------------------
  describe('cancel', () => {
    test('the proposer can cancel their own proposal', async () => {
      const t = await newTreasury();
      const id = await propose(t, A());
      await (await as(t, A()).cancelProposal(id)).wait();
      expect((await t.getProposal(id)).status).toBe(BigInt(Status.CANCELLED));
    });

    test('one other signer cannot cancel; a quorum can', async () => {
      const t = await newTreasury();
      const id = await propose(t, A());
      await (await as(t, B()).confirmProposal(id)).wait();
      await (await as(t, B()).cancelProposal(id)).wait();
      expect((await t.getProposal(id)).status).toBe(BigInt(Status.APPROVED)); // still alive
      await revertsWith(sc(t, B()).cancelProposal(id), 'AlreadyVoted');
      await (await as(t, C()).cancelProposal(id)).wait();
      expect((await t.getProposal(id)).status).toBe(BigInt(Status.CANCELLED));
    });
  });

  // -------------------------------------------------------------------------
  describe('administration by quorum', () => {
    test('adding a signer needs the quorum and the timelock, and kills pending proposals', async () => {
      const t = await newTreasury();
      const pending = await propose(t, A());
      const epoch0 = await t.signerEpoch();

      const id = await admin(t, A(), AdminAction.ADD_SIGNER, addr[4], Z, 0n, 0n, 0n, 'Dan');
      await revertsWith(sc(t, A()).executeProposal(id), 'InsufficientConfirmations');
      await (await as(t, B()).confirmProposal(id)).wait();
      await revertsWith(sc(t, A()).executeProposal(id), 'TimelockNotExpired');
      await advance(DAY + 1);
      await (await as(t, A()).executeProposal(id)).wait();

      expect(await t.isSigner(addr[4])).toBe(true);
      expect(await t.signerEpoch()).toBe(epoch0 + 1n);
      await revertsWith(sc(t, B()).confirmProposal(pending), 'StaleProposal');
      expect((await t.getProposalMeta(pending)).stale).toBe(true);
      // Anyone can clear a dead proposal.
      await (await as(t, C()).cancelProposal(pending)).wait();
      expect((await t.getProposal(pending)).status).toBe(BigInt(Status.CANCELLED));
    });

    test('a removed signer no longer counts: their earlier approval cannot carry a proposal', async () => {
      const t = await newTreasury({ signers: [1, 2, 3, 4, 5], threshold: 3 });
      const id = await propose(t, A());
      await (await as(t, D()).confirmProposal(id)).wait(); // A + D = 2 of 3
      await runAdmin(t, AdminAction.REMOVE_SIGNER, addr[4]);
      expect(await t.isSigner(addr[4])).toBe(false);
      await revertsWith(sc(t, C()).confirmProposal(id), 'StaleProposal');
      await advance(2 * DAY);
      await revertsWith(sc(t, A()).executeProposal(id), 'StaleProposal');
      await revertsWith(sc(t, D()).confirmProposal(id), 'NotSigner');
    });

    test('the signer count cannot fall below three', async () => {
      const t = await newTreasury();
      await revertsWith(sc(t, A()).proposeAdmin(AdminAction.REMOVE_SIGNER, addr[3], Z, 0, 0, 0, ''), 'InvalidSignerCount');
    });

    test('a lost wallet is replaced atomically', async () => {
      const t = await newTreasury();
      await runAdmin(t, AdminAction.SWAP_SIGNER, addr[3], addr[4], 0n, 0n, 0n, 'New Dan');
      expect(await t.isSigner(addr[3])).toBe(false);
      expect(await t.isSigner(addr[4])).toBe(true);
      expect((await t.getSigners()).length).toBe(3);
      await revertsWith(sc(t, C()).proposeWithdrawal(addr[7], E18, 0, 'r', 0, 0), 'NotSigner');
      await propose(t, D());
    });

    test('threshold and timelock changes are bounded', async () => {
      const t = await newTreasury();
      await revertsWith(sc(t, A()).proposeAdmin(AdminAction.SET_THRESHOLD, Z, Z, 1, 0, 0, ''), 'InvalidThreshold');
      await revertsWith(sc(t, A()).proposeAdmin(AdminAction.SET_THRESHOLD, Z, Z, 4, 0, 0, ''), 'InvalidThreshold');
      // equal to the signer count is refused too: one lost wallet would freeze the treasury
      await revertsWith(sc(t, A()).proposeAdmin(AdminAction.SET_THRESHOLD, Z, Z, 3, 0, 0, ''), 'InvalidThreshold');
      await revertsWith(sc(t, A()).proposeAdmin(AdminAction.SET_TIMELOCKS, Z, Z, 0, 0, DAY, ''), 'InvalidDelay');
      await revertsWith(sc(t, A()).proposeAdmin(AdminAction.SET_TIMELOCKS, Z, Z, 0, HOUR, 31 * DAY, ''), 'InvalidDelay');
      const four = await newTreasury({ signers: [1, 2, 3, 4] });
      await runAdmin(four, AdminAction.SET_THRESHOLD, Z, Z, 3n);
      expect(await four.requiredSignatures()).toBe(3n);
      const id = await propose(four, A());
      expect((await four.getProposalMeta(id)).required).toBe(3n);
    });

    test('a threshold equal to the signer count is refused at creation and by removals', async () => {
      await expect(newTreasury({ signers: [1, 2, 3], threshold: 3 })).rejects.toBeTruthy();
      const t = await newTreasury({ signers: [1, 2, 3, 4], threshold: 3 });
      // removing one would leave 3 signers with a threshold of 3
      await revertsWith(sc(t, A()).proposeAdmin(AdminAction.REMOVE_SIGNER, addr[4], Z, 0, 0, 0, ''), 'InvalidThreshold');
      // adding a signer is always allowed, so a group can widen its safety margin
      await runAdmin(t, AdminAction.ADD_SIGNER, addr[5], Z, 0n, 0n, 0n, 'Eve');
      expect((await t.getSigners()).length).toBe(5);
      const id = await propose(t, A());
      expect((await t.getProposalMeta(id)).required).toBe(3n);
    });

    test('the admin payload is on chain for reconciliation', async () => {
      const t = await newTreasury();
      const id = await admin(t, A(), AdminAction.ADD_SIGNER, addr[4], Z, 0n, 0n, 0n, 'Dan');
      const payload = await t.getAdminPayload(id);
      expect(payload.target).toBe(addr[4]);
      expect(Number(payload.action)).toBe(AdminAction.ADD_SIGNER);
      expect(Number((await t.getProposalMeta(id)).kind)).toBe(1);
    });
  });

  // -------------------------------------------------------------------------
  describe('pause', () => {
    test('one signer can pause for 24 hours; it ends by itself; re-pausing waits for a cooldown', async () => {
      const t = await newTreasury();
      const id = await propose(t, A());
      await (await as(t, B()).confirmProposal(id)).wait();
      await (await as(t, C()).emergencyPause()).wait();
      expect(await t.paused()).toBe(true);
      await advance(HOUR + 1);
      await revertsWith(sc(t, A()).executeProposal(id), 'TreasuryPaused');
      await revertsWith(sc(t, B()).emergencyPause(), 'PauseNotAvailable');

      await advance(DAY);
      expect(await t.paused()).toBe(false);
      await revertsWith(sc(t, B()).emergencyPause(), 'PauseNotAvailable'); // cooldown
      await (await as(t, A()).executeProposal(id)).wait();
      await advance(DAY + 1);
      await (await as(t, B()).emergencyPause()).wait();
    });

    test('a quorum can end a pause early, and admin actions still work while paused', async () => {
      const t = await newTreasury();
      await (await as(t, C()).emergencyPause()).wait();
      await runAdmin(t, AdminAction.SET_PAUSE, Z, Z, 0n);
      expect(await t.paused()).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  describe('ledger and live modes', () => {
    test('ledger mode records contributions and settles withdrawals as records only', async () => {
      const t = await newTreasury();
      await (await as(t, A()).recordContribution(addr[7], 1000, 0, 'MPESA1')).wait();
      expect((await t.contributions(addr[7])).contributionCount).toBe(1n);
      const id = await propose(t, A());
      await (await as(t, B()).confirmProposal(id)).wait();
      await advance(HOUR + 1);
      const before = await stable.balanceOf(addr[7]);
      await (await as(t, A()).executeProposal(id)).wait();
      expect(await stable.balanceOf(addr[7])).toBe(before);
    });

    test('going live is a quorum decision, one way, and kills ledger-era proposals', async () => {
      const t = await newTreasury();
      const ledgerProposal = await propose(t, A());
      await runAdmin(t, AdminAction.ACTIVATE_LIVE);
      expect(Number(await t.mode())).toBe(1);
      await revertsWith(sc(t, B()).confirmProposal(ledgerProposal), 'StaleProposal');
      await revertsWith(sc(t, A()).proposeAdmin(AdminAction.ACTIVATE_LIVE, Z, Z, 0, 0, 0, ''), 'AlreadyInLiveMode');
      await revertsWith(sc(t, A()).recordContribution(addr[7], 1000, 0, 'MPESA2'), 'WrongMode');
    });

    test('live mode moves real funds, charges the registry fee and caps it', async () => {
      const t = await newTreasury();
      await runAdmin(t, AdminAction.ACTIVATE_LIVE);
      await (await (stable.connect(accounts[5]) as ethers.Contract).approve(await t.getAddress(), 500n * E18)).wait();
      await (await (t.connect(accounts[5]) as ethers.Contract).deposit(500n * E18)).wait();
      // 0.3% of 500 goes to the collector on deposit
      expect(await stable.balanceOf(addr[6])).toBeGreaterThanOrEqual((500n * E18 * 30n) / 10000n);

      const collectorBefore = await stable.balanceOf(addr[6]);
      const recipientBefore = await stable.balanceOf(addr[8]);
      const id = await propose(t, A(), 100n * E18, 8);
      await (await as(t, B()).confirmProposal(id)).wait();
      await advance(DAY + 1);
      await (await as(t, A()).executeProposal(id)).wait();
      const fee = (100n * E18 * 30n) / 10000n;
      expect((await stable.balanceOf(addr[8])) - recipientBefore).toBe(100n * E18 - fee);
      expect((await stable.balanceOf(addr[6])) - collectorBefore).toBe(fee);
    });

    test('a hostile registry cannot charge more than the cap', async () => {
      const hostile = await deploy('HostileRegistry');
      const t = await newTreasury({ registryAddr: await hostile.getAddress() });
      await runAdmin(t, AdminAction.ACTIVATE_LIVE);
      await (await (stable.connect(accounts[5]) as ethers.Contract).approve(await t.getAddress(), 500n * E18)).wait();
      await (await (t.connect(accounts[5]) as ethers.Contract).deposit(500n * E18)).wait();
      const hostileFee = await stable.balanceOf(await hostile.getAddress());
      expect(hostileFee).toBe((500n * E18 * 100n) / 10000n); // 1%, not 50%
    });

    test('a registry that reverts never blocks the DAO from its own money', async () => {
      const broken = await deploy('RevertingRegistry');
      const t = await newTreasury({ registryAddr: await broken.getAddress() });
      await runAdmin(t, AdminAction.ACTIVATE_LIVE);
      await (await (stable.connect(accounts[5]) as ethers.Contract).approve(await t.getAddress(), 200n * E18)).wait();
      await (await (t.connect(accounts[5]) as ethers.Contract).deposit(200n * E18)).wait();
      const before = await stable.balanceOf(addr[8]);
      const id = await propose(t, A(), 50n * E18, 8);
      await (await as(t, B()).confirmProposal(id)).wait();
      await advance(DAY + 1);
      await (await as(t, A()).executeProposal(id)).wait();
      expect((await stable.balanceOf(addr[8])) - before).toBe(50n * E18);
    });
  });

  // -------------------------------------------------------------------------
  describe('platform pull and modules', () => {
    test('the subscription pull is off by default and bounded once granted', async () => {
      const t = await newTreasury();
      await runAdmin(t, AdminAction.ACTIVATE_LIVE);
      await (await (stable.connect(accounts[5]) as ethers.Contract).approve(await t.getAddress(), 300n * E18)).wait();
      await (await (t.connect(accounts[5]) as ethers.Contract).deposit(300n * E18)).wait();

      await revertsWith(sc(t, accounts[8]).paySubscription(E18), 'NotSubscriptionManager');
      await runAdmin(t, AdminAction.SET_SUBSCRIPTION, addr[8], Z, 5n * E18);
      await revertsWith(sc(t, accounts[8]).paySubscription(6n * E18), 'SubscriptionNotAllowed');
      await (await as(t, accounts[8]).paySubscription(5n * E18)).wait();
      await revertsWith(sc(t, accounts[8]).paySubscription(E18), 'SubscriptionNotAllowed'); // once per interval
      await advance(29 * DAY);
      await (await as(t, accounts[8]).paySubscription(E18)).wait();
    });

    test('a module proposal carries no approval of its own and needs the full threshold', async () => {
      const t = await newTreasury();
      await runAdmin(t, AdminAction.SET_APPROVED_MODULE, addr[9], Z, 1n);
      const m = as(t, accounts[9]);
      const id = await m.proposeWithdrawalByModule.staticCall(addr[7], E18, 0, 'rotation', 0, 0);
      await (await m.proposeWithdrawalByModule(addr[7], E18, 0, 'rotation', 0, 0)).wait();
      expect((await t.getProposal(id)).confirmations).toBe(0n);
      await (await as(t, A()).confirmProposal(id)).wait();
      expect((await t.getProposal(id)).status).toBe(BigInt(Status.PENDING));
      await (await as(t, B()).confirmProposal(id)).wait();
      expect((await t.getProposal(id)).status).toBe(BigInt(Status.APPROVED));
      await revertsWith(sc(t, accounts[5]).proposeWithdrawalByModule(addr[7], E18, 0, 'x', 0, 0), 'NotSigner');
    });
  });
});
