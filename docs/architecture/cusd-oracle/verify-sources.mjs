#!/usr/bin/env node
// Read-only on-chain evidence collector for the cUSD oracle Phase 1 source assessment.
// Makes only eth_call / eth_getCode / eth_getBlockByNumber requests. Sends no transactions.
//
//   CELO_RPC_URL=https://forno.celo.org node docs/architecture/cusd-oracle/verify-sources.mjs > evidence.json
//
// Output is JSON on stdout; paste or attach it to source-assessment.md as the "reproducible evidence".
import { ethers } from 'ethers';

const RPC = process.env.CELO_RPC_URL || 'https://forno.celo.org';
const CHAIN_ID = 42220;

const CUSD = '0x765DE816845861e75A25fCA122bb6898B8B1282a';
const CHAINLINK_CUSD_USD = '0xe38A27BE4E7d866327e09736F3C570F256FFd048'; // from the plan; also in docs-site/pages/integrations/index.mdx
// Pools configured in server/services/celoCusdUniswapOracle.ts
const POOLS = [
  { address: '0x34757893070B0FC5de37AaF2844255fF90F7F1E0', fee: 100, quote: 'USDC' },
  { address: '0x2d70cBAbf4d8e61d5317b62cBe912935FD94e0FE', fee: 100, quote: 'CELO' },
  { address: '0x079e7A44F42E9cd2442C3B9536244be634e8f888', fee: 3000, quote: 'CELO' },
];

const ERC20 = [
  'function symbol() view returns (string)',
  'function name() view returns (string)',
  'function decimals() view returns (uint8)',
  'function totalSupply() view returns (uint256)',
  'function balanceOf(address) view returns (uint256)',
];
const FEED = [
  'function description() view returns (string)',
  'function decimals() view returns (uint8)',
  'function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)',
];
const POOL = [
  'function token0() view returns (address)',
  'function token1() view returns (address)',
  'function liquidity() view returns (uint128)',
  'function slot0() view returns (uint160,int24,uint16,uint16,uint16,uint8,bool)',
  'function observe(uint32[]) view returns (int56[],uint160[])',
];

const attempt = async (fn) => {
  try { return { ok: true, value: await fn() }; }
  catch (e) { return { ok: false, error: String(e?.shortMessage || e?.message || e) }; }
};
const str = (v) => (typeof v === 'bigint' ? v.toString() : v);

const rpc = new ethers.JsonRpcProvider(RPC, CHAIN_ID, { staticNetwork: true });
const block = await rpc.getBlock('latest');
const out = {
  collectedAt: new Date().toISOString(),
  rpc: RPC,
  chainId: CHAIN_ID,
  latestBlock: { number: block.number, timestamp: block.timestamp },
};

// 1. Token identity
const token = new ethers.Contract(CUSD, ERC20, rpc);
out.token = {
  address: CUSD,
  hasCode: (await rpc.getCode(CUSD)) !== '0x',
  symbol: await attempt(() => token.symbol()),
  name: await attempt(() => token.name()),
  decimals: await attempt(async () => Number(await token.decimals())),
};

// 2. Chainlink feed: does it exist, what does it say, how old is it?
const feed = new ethers.Contract(CHAINLINK_CUSD_USD, FEED, rpc);
const feedCode = (await rpc.getCode(CHAINLINK_CUSD_USD)) !== '0x';
const round = await attempt(() => feed.latestRoundData());
out.chainlink = {
  address: CHAINLINK_CUSD_USD,
  hasCode: feedCode,
  description: await attempt(() => feed.description()),
  decimals: await attempt(async () => Number(await feed.decimals())),
  latestRound: round.ok
    ? {
        roundId: str(round.value[0]),
        answer: str(round.value[1]),
        updatedAt: Number(round.value[3]),
        ageSeconds: block.timestamp - Number(round.value[3]),
        answeredInRound: str(round.value[4]),
      }
    : round,
};

// 3. Uniswap V3 pools configured in the repo
out.pools = [];
for (const cfg of POOLS) {
  const p = new ethers.Contract(cfg.address, POOL, rpc);
  const hasCode = (await rpc.getCode(cfg.address)) !== '0x';
  const entry = { ...cfg, hasCode };
  if (hasCode) {
    const [t0, t1, liq, slot0, obs] = await Promise.all([
      attempt(() => p.token0()), attempt(() => p.token1()), attempt(() => p.liquidity()),
      attempt(() => p.slot0()), attempt(() => p.observe([300, 0])),
    ]);
    entry.token0 = t0; entry.token1 = t1;
    entry.activeLiquidity = liq.ok ? str(liq.value) : liq;
    entry.observationCardinality = slot0.ok ? Number(slot0.value[3]) : slot0;
    entry.twap300s = obs.ok
      ? { meanTick: Number((obs.value[0][1] - obs.value[0][0]) / 300n) }
      : obs;
    if (t0.ok && t1.ok) {
      const b0 = await attempt(async () => new ethers.Contract(t0.value, ERC20, rpc).balanceOf(cfg.address));
      const b1 = await attempt(async () => new ethers.Contract(t1.value, ERC20, rpc).balanceOf(cfg.address));
      entry.balancesRaw = { token0: b0.ok ? str(b0.value) : b0, token1: b1.ok ? str(b1.value) : b1 };
    }
  }
  out.pools.push(entry);
}

console.log(JSON.stringify(out, null, 2));
