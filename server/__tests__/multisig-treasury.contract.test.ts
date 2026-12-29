/**
 * MultiSigTreasury as the platform multisig: the delay starts at the third approval, approvals expire,
 * signer changes invalidate pending approvals, and a PlatformRegistry it owns can only change through it.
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


function compile() {
  const files = ['contracts/MultiSigTreasury.sol', 'contracts/PlatformRegistry.sol', 'test/MockERC20.sol'];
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
const GAS = { gasLimit: 8_000_000 };

describe.skipIf(!solc || !ganache)('MultiSigTreasury as the platform multisig', () => {
  let art: ReturnType<typeof compile>;
  let provider: ethers.BrowserProvider;
  let raw: any;
  let accounts: ethers.JsonRpcSigner[];
  let addr: string[];
  const S = (n: number) => accounts[n]; // signers are accounts 1-5
  const PAYEE = 7, OUTSIDER = 8, COLLECTOR = 9, NEWSIGNER = 6;
  let mtaa: ethers.Contract;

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
  const revertsWith = async (p: Promise<any>, text: string) => { await expect(p).rejects.toThrow(new RegExp(text)); };
  const payData = (amount: bigint) => mtaa.interface.encodeFunctionData('transfer', [addr[PAYEE], amount]);

  async function newMultisig() {
    const m = await deploy('MultiSigTreasury', await mtaa.getAddress(), [addr[1], addr[2], addr[3], addr[4], addr[5]]);
    await (await mtaa.mint(await m.getAddress(), 1_000_000n * E18)).wait();
    return m;
  }
  async function submit(m: ethers.Contract, target: string, data: string, from = 1) {
    const id = await m.transactionCount();
    await (await as(m, S(from)).submitTransaction(target, 0, data, GAS)).wait();
    return id as bigint;
  }
  async function confirm(m: ethers.Contract, id: bigint, who: number[]) {
    for (const n of who) await (await as(m, S(n)).confirmTransaction(id, GAS)).wait();
  }
  const exec = async (m: ethers.Contract, id: bigint) => (await as(m, accounts[OUTSIDER]).executeTransaction(id, GAS)).wait();
  /** Submit, approve with signers 1-3, wait the full delay, execute. */
  async function pass(m: ethers.Contract, target: string, data: string) {
    const id = await submit(m, target, data);
    await confirm(m, id, [1, 2, 3]);
    await advance(48 * HOUR + 1);
    await exec(m, id);
    return id;
  }

  beforeAll(async () => {
    art = compile();
    raw = ganache.provider({ logging: { quiet: true }, chain: { hardfork: 'shanghai' }, wallet: { totalAccounts: 10, defaultBalance: 1000 } });
    provider = new ethers.BrowserProvider(raw);
    accounts = await Promise.all([0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => provider.getSigner(i)));
    addr = await Promise.all(accounts.map((a) => a.getAddress()));
    mtaa = await deploy('MockERC20', 'MTAA', 'MTAA', 18);
  }, 120000);

  describe('the delay starts at the third approval', () => {
    test('a proposal approved late still waits the full 48 hours', async () => {
      const m = await newMultisig();
      const id = await submit(m, await mtaa.getAddress(), payData(50_000n * E18));
      await advance(6 * DAY); // approved on day 6; the old contract would let it run at once
      await confirm(m, id, [1, 2, 3]);
      await revertsWith(sc(m, accounts[OUTSIDER]).executeTransaction(id), 'Timelock not expired');
      await advance(48 * HOUR - 60);
      await revertsWith(sc(m, accounts[OUTSIDER]).executeTransaction(id), 'Timelock not expired');
      await advance(120);
      await exec(m, id);
      expect(await mtaa.balanceOf(addr[PAYEE])).toBeGreaterThanOrEqual(50_000n * E18);
    });

    test('two approvals never schedule it; dropping below three cancels the schedule and the delay restarts', async () => {
      const m = await newMultisig();
      const id = await submit(m, await mtaa.getAddress(), payData(1n * E18));
      await confirm(m, id, [1, 2]);
      expect((await m.getTransactionStatus(id)).scheduledFor).toBe(0n);
      await advance(3 * DAY);
      await revertsWith(sc(m, accounts[OUTSIDER]).executeTransaction(id), 'Need 3\\+ confirmations');
      await confirm(m, id, [3]);
      expect((await m.getTransactionStatus(id)).scheduledFor).toBeGreaterThan(0n);
      await (await as(m, S(2)).revokeConfirmation(id, GAS)).wait();
      expect((await m.getTransactionStatus(id)).scheduledFor).toBe(0n);
      await advance(48 * HOUR + 1);
      await revertsWith(sc(m, accounts[OUTSIDER]).executeTransaction(id), 'Need 3\\+ confirmations');
      await confirm(m, id, [4]); // back to three: a fresh 48 hours starts now
      await revertsWith(sc(m, accounts[OUTSIDER]).executeTransaction(id), 'Timelock not expired');
      await advance(48 * HOUR + 1);
      await exec(m, id);
    });
  });

  describe('decisions expire', () => {
    test('approval must finish within 7 days of submission', async () => {
      const m = await newMultisig();
      const id = await submit(m, await mtaa.getAddress(), payData(1n * E18));
      await advance(7 * DAY + 60);
      await revertsWith(sc(m, S(1)).confirmTransaction(id), 'Approval window closed');
    });

    test('an approved transaction expires 7 days after its delay ends', async () => {
      const m = await newMultisig();
      const id = await submit(m, await mtaa.getAddress(), payData(1n * E18));
      await confirm(m, id, [1, 2, 3]);
      await advance(48 * HOUR + 7 * DAY - 60); // still inside the window
      const before = await mtaa.balanceOf(addr[PAYEE]);
      await exec(m, id);
      expect((await mtaa.balanceOf(addr[PAYEE])) - before).toBe(1n * E18);

      const old = await submit(m, await mtaa.getAddress(), payData(2n * E18));
      await confirm(m, old, [1, 2, 3]);
      await advance(48 * HOUR + 7 * DAY + 60); // a year-old approval used to still pay out
      await revertsWith(sc(m, accounts[OUTSIDER]).executeTransaction(old), 'Transaction expired');
    });
  });

  describe('signer changes invalidate pending approvals', () => {
    test('a rotated-out signer\'s approval cannot be used, and the pending transaction cannot be revived', async () => {
      const m = await newMultisig();
      const pay = await submit(m, await mtaa.getAddress(), payData(5n * E18));
      await confirm(m, pay, [1, 2, 3]);
      // signer 3 is compromised and replaced through the multisig itself
      const rot = await submit(m, await m.getAddress(), m.interface.encodeFunctionData('replaceSigner', [addr[3], addr[NEWSIGNER]]), 1);
      await confirm(m, rot, [1, 2, 4]);
      await advance(48 * HOUR + 1);
      await exec(m, rot);
      expect(await m.signerEpoch()).toBe(1n);
      await revertsWith(sc(m, accounts[OUTSIDER]).executeTransaction(pay), 'Stale after signer change');
      await revertsWith(sc(m, S(4)).confirmTransaction(pay), 'Stale after signer change');
      // a fresh proposal under the new set works, and the old key cannot take part
      await revertsWith(sc(m, S(3)).submitTransaction(await mtaa.getAddress(), 0, payData(1n)), 'Only signer');
      const fresh = await submit(m, await mtaa.getAddress(), payData(1n * E18), 1);
      await confirm(m, fresh, [1, 2, 4]);
      await advance(48 * HOUR + 1);
      await exec(m, fresh);
    });
  });

  describe('authorization', () => {
    test('only signers propose, approve or revoke; anyone may execute, and the money goes to the approved payee', async () => {
      const m = await newMultisig();
      const out = accounts[OUTSIDER];
      await revertsWith(sc(m, out).submitTransaction(await mtaa.getAddress(), 0, payData(1n)), 'Only signer');
      const id = await submit(m, await mtaa.getAddress(), payData(7n * E18));
      await revertsWith(sc(m, out).confirmTransaction(id), 'Only signer');
      await revertsWith(sc(m, out).revokeConfirmation(id), 'Only signer');
      await confirm(m, id, [1, 2, 3]);
      await advance(48 * HOUR + 1);
      const payee0 = await mtaa.balanceOf(addr[PAYEE]);
      const out0 = await mtaa.balanceOf(addr[OUTSIDER]);
      await exec(m, id); // sent by the outsider
      expect((await mtaa.balanceOf(addr[PAYEE])) - payee0).toBe(7n * E18);
      expect(await mtaa.balanceOf(addr[OUTSIDER])).toBe(out0);
    });
  });

  describe('it is the owner of the platform contracts', () => {
    test('a PlatformRegistry owned by the multisig can only change through it, after the delay', async () => {
      const m = await newMultisig();
      const reg = await deploy('PlatformRegistry', await m.getAddress(), 30, addr[COLLECTOR]);
      expect(await reg.owner()).toBe(await m.getAddress());
      // no signer, and not the deployer, can change the fee directly
      for (const who of [S(1), accounts[0], accounts[OUTSIDER]]) {
        await revertsWith(sc(reg, who).setFee(50, addr[COLLECTOR]), 'OwnableUnauthorizedAccount');
      }
      // it has to be allowlisted first, by a multisig decision of its own
      const setFee = reg.interface.encodeFunctionData('setFee', [50, addr[COLLECTOR]]);
      const blocked = await submit(m, await reg.getAddress(), setFee);
      await confirm(m, blocked, [1, 2, 3]);
      await advance(48 * HOUR + 1);
      await revertsWith(sc(m, accounts[OUTSIDER]).executeTransaction(blocked), 'Target not allowed');
      await pass(m, await m.getAddress(), m.interface.encodeFunctionData('setAllowedTarget', [await reg.getAddress(), true]));
      // now a new fee goes through the same process, and the registry's own cap still applies
      expect(await reg.feeBps()).toBe(30n);
      await pass(m, await reg.getAddress(), reg.interface.encodeFunctionData('setFee', [50, addr[COLLECTOR]]));
      expect(await reg.feeBps()).toBe(50n);
      const tooHigh = await submit(m, await reg.getAddress(), reg.interface.encodeFunctionData('setFee', [101, addr[COLLECTOR]]));
      await confirm(m, tooHigh, [1, 2, 3]);
      await advance(48 * HOUR + 1);
      await revertsWith(sc(m, accounts[OUTSIDER]).executeTransaction(tooHigh), 'Transaction failed');
      expect(await reg.feeBps()).toBe(50n);
    });

    test('ownership moves to the multisig in two steps, and the multisig accepts it with its own decision', async () => {
      const m = await newMultisig();
      const reg = await deploy('PlatformRegistry', addr[0], 30, addr[COLLECTOR]);
      await (await reg.transferOwnership(await m.getAddress())).wait();
      expect(await reg.owner()).toBe(addr[0]); // not owner yet: Ownable2Step
      await pass(m, await m.getAddress(), m.interface.encodeFunctionData('setAllowedTarget', [await reg.getAddress(), true]));
      await pass(m, await reg.getAddress(), reg.interface.encodeFunctionData('acceptOwnership'));
      expect(await reg.owner()).toBe(await m.getAddress());
      await revertsWith(sc(reg, accounts[0]).setFee(10, addr[COLLECTOR]), 'OwnableUnauthorizedAccount'); // the deployer is out
    });
  });
});
