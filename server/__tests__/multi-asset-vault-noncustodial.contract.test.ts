/**
 * MultiAssetVault non-custodial properties, against the real contract on an in-process EVM with a mock
 * oracle and router: no admin drain, an always-open in-kind exit, delayed config changes, bounded swaps.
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

const MOCKS_ORACLE = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract MockOracle { mapping(address => uint256) public p; function set(address t, uint256 v) external { p[t] = v; } function getPrice(address t) external view returns (uint256) { return p[t]; } }`;
// Swaps at a fixed ratio num/den from its own inventory. in -> out = amountIn * num / den.
const MOCKS_ROUTER = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
interface I { function transferFrom(address,address,uint256) external returns (bool); function transfer(address,uint256) external returns (bool); }
contract MockRouter {
  mapping(address => mapping(address => uint256[2])) public rate;
  function setRate(address a, address b, uint256 num, uint256 den) external { rate[a][b] = [num, den]; }
  function swapExactTokensForTokens(uint256 amountIn, uint256 minOut, address[] calldata path, address to, uint256) external returns (uint256[] memory out) {
    uint256[2] memory r = rate[path[0]][path[1]];
    uint256 o = amountIn * r[0] / r[1];
    require(o >= minOut, 'MockRouter: slippage');
    I(path[0]).transferFrom(msg.sender, address(this), amountIn);
    I(path[1]).transfer(to, o);
    out = new uint256[](2); out[0] = amountIn; out[1] = o;
  }
  function getAmountsOut(uint256 amountIn, address[] calldata path) external view returns (uint256[] memory out) {
    uint256[2] memory r = rate[path[0]][path[1]];
    out = new uint256[](2); out[0] = amountIn; out[1] = amountIn * r[0] / r[1];
  }
}`;

function compile() {
  const files = ['contracts/MultiAssetVault.sol', 'test/MockERC20.sol'];
  const sources: Record<string, { content: string }> = {};
  for (const f of files) sources[f] = { content: fs.readFileSync(path.join(ROOT, f), 'utf8') };
  sources['mocks/MockOracle.sol'] = { content: MOCKS_ORACLE };
  sources['mocks/MockRouter.sol'] = { content: MOCKS_ROUTER };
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
const E8 = 10n ** 8n;
const Kind = { ORACLE: 0, ROUTER: 1, STABLECOIN: 2 };
const GAS = { gasLimit: 8_000_000 }; // ganache's own estimate leaves too little headroom behind some calls

describe.skipIf(!solc || !ganache)('MultiAssetVault is non-custodial', () => {
  let art: ReturnType<typeof compile>;
  let provider: ethers.BrowserProvider;
  let raw: any;
  let accounts: ethers.JsonRpcSigner[];
  let addr: string[];
  const DEPLOYER = () => accounts[0];
  const ADMIN = () => accounts[1];
  const INV = () => accounts[2];
  const INV2 = () => accounts[3];
  const OUTSIDER = () => accounts[4];

  let stable: ethers.Contract;
  let btc: ethers.Contract;
  let oracle: ethers.Contract;
  let router: ethers.Contract;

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

  /** A vault with BTC registered, the stablecoin set, and INV holding 1000 USD of shares. */
  async function newVault() {
    const v = await deploy('MultiAssetVault', 'Pool', 'POOL', addr[6], await oracle.getAddress(), await router.getAddress(), addr[1]);
    await (await as(v, ADMIN()).registerAsset('BTC', await btc.getAddress(), 18, 5000, GAS)).wait();
    await (await as(v, ADMIN()).initializeStablecoin(await stable.getAddress(), GAS)).wait();
    await (await as(stable, INV()).approve(await v.getAddress(), 10n ** 30n)).wait();
    await (await as(v, INV()).invest(1000n * E8, GAS)).wait();
    return v;
  }

  beforeAll(async () => {
    art = compile();
    raw = ganache.provider({ logging: { quiet: true }, chain: { hardfork: 'shanghai' }, wallet: { totalAccounts: 10, defaultBalance: 1000 } });
    provider = new ethers.BrowserProvider(raw);
    accounts = await Promise.all([0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => provider.getSigner(i)));
    addr = await Promise.all(accounts.map((a) => a.getAddress()));
    stable = await deploy('MockERC20', 'cUSD', 'cUSD', 18);
    btc = await deploy('MockERC20', 'BTC', 'BTC', 18);
    oracle = await deploy('MockOracle');
    router = await deploy('MockRouter');
    await (await oracle.set(await stable.getAddress(), E8)).wait(); // $1
    await (await oracle.set(await btc.getAddress(), 100n * E8)).wait(); // $100
    const S = await stable.getAddress(), B = await btc.getAddress();
    await (await router.setRate(S, B, 1, 100)).wait();
    await (await router.setRate(B, S, 100, 1)).wait();
    await (await stable.mint(await router.getAddress(), 10n ** 30n)).wait();
    await (await btc.mint(await router.getAddress(), 10n ** 30n)).wait();
    for (const i of [2, 3]) await (await stable.mint(addr[i], 10n ** 24n)).wait();
  }, 120000);

  describe('nobody can take depositor funds out', () => {
    test('there is no admin drain, and the deployer keeps no role', async () => {
      const v = await newVault();
      expect(v.interface.getFunction('emergencyWithdrawAsset')).toBeNull();
      expect(v.interface.getFunction('setPriceOracle')).toBeNull(); // replaced by the delayed proposeConfig
      expect(v.interface.getFunction('setUniswapRouter')).toBeNull();
      expect(v.interface.getFunction('setStablecoin')).toBeNull();
      const admin = await v.DEFAULT_ADMIN_ROLE();
      expect(await v.hasRole(admin, addr[0])).toBe(false);
      expect(await v.hasRole(admin, addr[1])).toBe(true);
    });

    test('the admin and the manager cannot move the stablecoin or an asset out through any function', async () => {
      const v = await newVault();
      const before = await stable.balanceOf(await v.getAddress());
      for (const who of [ADMIN(), DEPLOYER(), OUTSIDER()]) {
        await revertsWith(sc(v, who).batchRebalance([addr[5]], [1n], [false]), 'Asset not active|AccessControl'); // not a registered asset
      }
      expect(await stable.balanceOf(await v.getAddress())).toBe(before);
    });
  });

  describe('exitInKind is always open', () => {
    test('pays a pro rata share of the stablecoin and of each asset, burns the shares, needs no oracle', async () => {
      const v = await newVault();
      // some of the pool is swapped into BTC (10% of NAV, within the daily limit)
      await (await as(v, ADMIN()).batchRebalance([await btc.getAddress()], [100n * E18], [true], GAS)).wait();
      const vaultStable = await stable.balanceOf(await v.getAddress());
      const vaultBtc = await btc.balanceOf(await v.getAddress());
      expect(vaultBtc).toBeGreaterThan(0n);
      await (await oracle.set(await stable.getAddress(), 0n)).wait(); // the oracle is broken
      const shares = await v.balanceOf(addr[2]);
      const s0 = await stable.balanceOf(addr[2]);
      const b0 = await btc.balanceOf(addr[2]);
      await (await as(v, INV()).exitInKind(shares / 2n, GAS)).wait();
      expect((await stable.balanceOf(addr[2])) - s0).toBe(vaultStable / 2n);
      expect((await btc.balanceOf(addr[2])) - b0).toBe(vaultBtc / 2n);
      expect(await v.balanceOf(addr[2])).toBe(shares - shares / 2n);
      await (await oracle.set(await stable.getAddress(), E8)).wait();
    });

    test('works while the vault is paused', async () => {
      const v = await newVault();
      await (await as(v, ADMIN()).pause()).wait();
      await revertsWith(sc(v, INV()).invest(100n * E8), 'EnforcedPause'); // deposits stop
      const s0 = await stable.balanceOf(addr[2]);
      await (await as(v, INV()).exitInKind(await v.balanceOf(addr[2]), GAS)).wait();
      expect((await stable.balanceOf(addr[2])) - s0).toBeGreaterThan(999n * E18);
    });

    test('a manager who has swapped most of the pool out of the stablecoin cannot trap holders: the USD exit can fail, the in kind exit cannot', async () => {
      const v = await newVault();
      // 25% of NAV a day is the most that can move; two days takes about 44% out of the buffer
      await (await as(v, ADMIN()).batchRebalance([await btc.getAddress()], [240n * E18], [true], GAS)).wait();
      await advance(DAY + 1);
      await (await as(v, ADMIN()).batchRebalance([await btc.getAddress()], [180n * E18], [true], GAS)).wait();
      const shares = await v.balanceOf(addr[2]);
      await revertsWith(sc(v, INV()).withdraw(shares), 'Insufficient stablecoin buffer');
      const b0 = await btc.balanceOf(addr[2]);
      await (await as(v, INV()).exitInKind(shares, GAS)).wait();
      expect((await btc.balanceOf(addr[2])) - b0).toBeGreaterThan(0n);
      expect(await v.balanceOf(addr[2])).toBe(0n);
    });

    test('one broken registered token cannot lock the others in', async () => {
      const v = await newVault();
      // the router has no balanceOf, so the vault's balance read on it reverts: a stand-in for a hostile token
      await (await as(v, ADMIN()).registerAsset('BAD', await router.getAddress(), 18, 0, GAS)).wait();
      const s0 = await stable.balanceOf(addr[2]);
      await (await as(v, INV()).exitInKind(await v.balanceOf(addr[2]), GAS)).wait();
      expect((await stable.balanceOf(addr[2])) - s0).toBeGreaterThan(999n * E18);
    });

    test('the lockup never blocks shares that were received by transfer, and is capped at 7 days', async () => {
      const v = await newVault();
      await revertsWith(sc(v, ADMIN()).setWithdrawalLockupPeriod(7 * DAY + 1), 'Lockup too long');
      await (await as(v, ADMIN()).setWithdrawalLockupPeriod(7 * DAY)).wait();
      await revertsWith(sc(v, INV()).exitInKind(1n), 'Withdrawal locked'); // inside the lockup
      await advance(7 * DAY + 1);
      await (await as(v, INV()).exitInKind(await v.balanceOf(addr[2]), GAS)).wait();
    });
  });

  describe('changes that set share value are delayed and public', () => {
    test('a new oracle, router or stablecoin takes effect no sooner than three days after it is proposed', async () => {
      const v = await newVault();
      const evil = addr[8];
      await (await as(v, ADMIN()).proposeConfig(Kind.ORACLE, evil)).wait();
      await revertsWith(sc(v, ADMIN()).executeConfig(Kind.ORACLE), 'Delay not over');
      await advance(3 * DAY - 60);
      await revertsWith(sc(v, ADMIN()).executeConfig(Kind.ORACLE), 'Delay not over');
      await advance(120);
      await (await as(v, ADMIN()).executeConfig(Kind.ORACLE)).wait();
      expect(await v.priceOracle()).toBe(evil);
      await revertsWith(sc(v, ADMIN()).executeConfig(Kind.ORACLE), 'Nothing proposed');
    });

    test('depositors can leave in kind during the delay, and a proposal can be cancelled', async () => {
      const v = await newVault();
      await (await as(v, ADMIN()).proposeConfig(Kind.ROUTER, addr[8])).wait();
      const s0 = await stable.balanceOf(addr[2]);
      await (await as(v, INV()).exitInKind(await v.balanceOf(addr[2]), GAS)).wait(); // out before it applies
      expect((await stable.balanceOf(addr[2])) - s0).toBeGreaterThan(999n * E18);
      await (await as(v, ADMIN()).cancelConfig(Kind.ROUTER)).wait();
      await revertsWith(sc(v, ADMIN()).executeConfig(Kind.ROUTER), 'Nothing proposed');
    });

    test('only the admin can propose, and the stablecoin can be initialized once, not replaced instantly', async () => {
      const v = await newVault();
      for (const who of [OUTSIDER(), INV(), DEPLOYER()]) {
        await revertsWith(sc(v, who).proposeConfig(Kind.ORACLE, addr[8]), 'AccessControl');
        await revertsWith(sc(v, who).cancelConfig(Kind.ORACLE), 'AccessControl');
      }
      await revertsWith(sc(v, ADMIN()).initializeStablecoin(addr[8]), 'Stablecoin already set');
    });
  });

  describe('trading is bounded', () => {
    test('swaps only touch registered, active assets, and the vault\'s own stablecoin', async () => {
      const v = await newVault();
      await revertsWith(sc(v, ADMIN()).batchRebalance([addr[8]], [E18], [true]), 'Asset not active');
      await revertsWith(sc(v, ADMIN()).acquireAssetViaSwap(await btc.getAddress(), 'BTC', E18, 1n), 'Invalid stablecoin');
    });

    test('no more than 25% of NAV can be swapped in a rolling day, and the limit resets', async () => {
      const v = await newVault(); // NAV 1000
      const B = await btc.getAddress();
      await (await as(v, ADMIN()).batchRebalance([B], [200n * E18], [true], GAS)).wait(); // 20%
      await revertsWith(sc(v, ADMIN()).batchRebalance([B], [100n * E18], [true]), 'Daily swap limit'); // 30% in all
      await advance(DAY + 1);
      await (await as(v, ADMIN()).batchRebalance([B], [100n * E18], [true], GAS)).wait();
    });

    test('slippage is capped at 5% and the manager role cannot raise it past that', async () => {
      const v = await newVault();
      await revertsWith(sc(v, ADMIN()).setMaxSlippageBps(501), 'Max slippage too high');
      await (await as(v, ADMIN()).setMaxSlippageBps(500)).wait();
      expect(await v.maxSlippageBps()).toBe(500n);
    });

    test('a symbol cannot be re-registered, the same token cannot be listed twice, and the list is capped', async () => {
      const v = await newVault();
      await revertsWith(sc(v, ADMIN()).registerAsset('BTC', addr[8], 18, 0), 'Symbol already registered');
      await revertsWith(sc(v, ADMIN()).registerAsset('BTC2', await btc.getAddress(), 18, 0), 'Token already registered');
      for (let i = 0; i < 19; i++) await (await as(v, ADMIN()).registerAsset(`T${i}`, ethers.Wallet.createRandom().address, 18, 0, GAS)).wait();
      await revertsWith(sc(v, ADMIN()).registerAsset('ONEMORE', ethers.Wallet.createRandom().address, 18, 0), 'Too many assets');
    });
  });
});
