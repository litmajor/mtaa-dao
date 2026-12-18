/**
 * A treasury works in its own token's units. The factory's default "small transfer" limit is 50 whole tokens
 * whatever the token's decimals, so a 6-decimal asset (USDC, USDT) keeps the long timelock for larger amounts.
 */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { ethers } from 'ethers';
import { compile, ganache, solc } from './helpers/treasuryTestKit';

const PORT = 22545 + Math.floor(Math.random() * 1000);
const CHAIN_ID = 42220;

describe.skipIf(!solc || !ganache)('treasury limits follow the asset decimals', () => {
  let art: ReturnType<typeof compile>;
  let server: any;
  let rpc: ethers.JsonRpcProvider;
  let accounts: ethers.JsonRpcSigner[];
  let addr: string[];

  const deploy = async (name: string, ...args: any[]) => {
    const c = await new ethers.ContractFactory(art[name].abi, art[name].bytecode, accounts[0]).deploy(...args);
    await c.waitForDeployment();
    return c;
  };
  async function treasuryFor(decimals: number) {
    const token = await deploy('MockERC20', `T${decimals}`, `T${decimals}`, decimals);
    const registry = await deploy('PlatformRegistry', addr[0], 30, addr[6]);
    const impl = await deploy('ChamaTreasury');
    const factory: any = await deploy('ChamaTreasuryFactory', await token.getAddress(), addr[0], await impl.getAddress());
    await (await factory.setRegistry(await registry.getAddress())).wait();
    const key = `asset-${decimals}-${Math.random()}`;
    await (await factory.deployTreasury('Asset Chama', key, [addr[1], addr[2], addr[3]], ['A', 'B', 'C'], 2, 2)).wait();
    const t = new ethers.Contract(await factory.getTreasuryByDaoId(key), art.ChamaTreasury.abi, rpc);
    return { token: token as any, factory, t };
  }

  beforeAll(async () => {
    art = compile();
    server = ganache.server({ logging: { quiet: true }, chain: { hardfork: 'shanghai', chainId: CHAIN_ID }, wallet: { totalAccounts: 10, defaultBalance: 1000 } });
    await server.listen(PORT);
    rpc = new ethers.JsonRpcProvider(`http://127.0.0.1:${PORT}`, undefined, { staticNetwork: ethers.Network.from(CHAIN_ID) });
    accounts = await Promise.all([0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => rpc.getSigner(i)));
    addr = await Promise.all(accounts.map((a) => a.getAddress()));
  }, 240000);

  afterAll(async () => {
    rpc?.destroy();
    await server?.close();
  });

  test.each([6, 18])('the default small-transfer limit is 50 whole tokens at %i decimals', async (decimals) => {
    const { factory, t } = await treasuryFor(decimals);
    const fifty = 50n * 10n ** BigInt(decimals);
    expect(await factory.defaultSmallTransferLimit()).toBe(fifty);
    expect(await t.smallTransferLimit()).toBe(fifty);
  }, 120000);

  test('a 6-decimal treasury gives a larger amount the long delay and a small one the short delay', async () => {
    const { t } = await treasuryFor(6);
    const unit = 10n ** 6n;
    const proposeAs1 = t.connect(accounts[1]) as ethers.Contract;
    const small = await proposeAs1.proposeWithdrawal.staticCall(addr[7], 10n * unit, 0, 'small', 0, 0).catch(() => null);
    await (await proposeAs1.proposeWithdrawal(addr[7], 10n * unit, 0, 'small', 0, 0)).wait();
    await (await proposeAs1.proposeWithdrawal(addr[7], 500n * unit, 0, 'large', 0, 0)).wait();
    void small;
    const count = Number(await t.proposalCount());
    const a = await t.getProposal(count - 2);
    const b = await t.getProposal(count - 1);
    const smallDelay = Number(await t.smallTransferDelay());
    const largeDelay = Number(await t.largeTransferDelay());
    expect(largeDelay).toBeGreaterThan(smallDelay);
    // the later proposal waits roughly the long delay, the earlier one the short delay
    expect(Number(b.executableAfter) - Number(a.executableAfter)).toBeGreaterThan(largeDelay - smallDelay - 60);
  }, 120000);
});
