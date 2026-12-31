import { describe, expect, it, vi } from 'vitest';
import {
  CUSD_COMPOSITE_IDENTITY,
  CUSD_COMPOSITE_AUTHORITY_ID,
  CUSD_COMPOSITE_POLICY_VERSION,
  DEFAULT_CUSD_COMPOSITE_ACTIVATION_POLICY,
  ageOfObservation,
  calculateCUsdCompositePriceFixed18,
  fixed18ToDecimal,
  getCUsdCompositeActivationBlockers,
  isValidCUsdCompositeEvidence,
  humanRatioFromTickFixed,
  meanTickFromCumulatives,
  parseUsdNotional,
  readCeloCusdCompositeValuation,
  tickRatioFixed,
  type CUsdCompositeActivationPolicy,
} from './cusdCompositeValuationAuthority';
import type { ChainlinkFeedConfig } from './chainlinkFeedReader';

const feed: ChainlinkFeedConfig = {
  symbol: 'USDT',
  chainId: 42220,
  address: CUSD_COMPOSITE_IDENTITY.chainlinkFeedAddress,
  heartbeatSeconds: 240,
  expectedDescription: 'USDT / USD',
  mode: 'quorum',
  kind: 'direct',
  onMissing: 'fail',
};

function approvedPolicy(): CUsdCompositeActivationPolicy {
  return {
    enabled: true,
    architectureApprovalReference: 'phase-2.0-test-approval',
    singleAuthorityRiskApprovalReference: 'test-risk-approval',
    productionRpcIdentityApproved: true,
    productionFeedConfigurationApproved: true,
    poolConfigurationApproved: true,
    deployedOracleAndVaultReferencesVerified: true,
    stagingIntegrationVerified: true,
    migration084VerifiedInStaging: true,
    maxSupportedNotionalUsd: '10000',
    requiredDepthNotionalsUsd: ['100', '1000'],
    maxExecutionCostBps: 100,
    maxSpotTwapDeviationBps: 50,
    activityScanMaxBlocks: 4096,
  };
}

describe('cUSD/USDm composite authority fixed-point arithmetic', () => {
  it('fails closed without throwing when evidence has malformed address types', () => {
    expect(() => isValidCUsdCompositeEvidence({
      authorityId: CUSD_COMPOSITE_AUTHORITY_ID,
      policyVersion: CUSD_COMPOSITE_POLICY_VERSION,
      assetAddress: 42220,
    }, 1, '1')).not.toThrow();
    expect(isValidCUsdCompositeEvidence({
      authorityId: CUSD_COMPOSITE_AUTHORITY_ID,
      policyVersion: CUSD_COMPOSITE_POLICY_VERSION,
      assetAddress: 42220,
    }, 1, '1')).toBe(false);
  });

  it('uses floor rounding for negative mean ticks', () => {
    expect(meanTickFromCumulatives(0n, -1_501n, 300)).toBe(-6);
  });

  it('normalizes Uniswap raw token ratios using the configured decimals', () => {
    const rawParityTick = 276_324;
    const human = humanRatioFromTickFixed(rawParityTick, 6, 18);
    const normalized = Number(human) / 1e60;
    expect(normalized).toBeCloseTo(1, 4);
    expect(humanRatioFromTickFixed(0, 6, 18)).toBe(10n ** 48n);
  });

  it('computes USDm/USD in the reciprocal orientation and scales the Chainlink answer', () => {
    const result = calculateCUsdCompositePriceFixed18(
      276_314,
      6,
      18,
      99_888_241n,
      8,
    );
    const usdMPerUsdt = Number(result.usdMPerUsdtFixed18) / 1e18;
    const usdtPerUsdM = Number(result.usdtPerUsdMFixed18) / 1e18;
    const price = Number(result.priceUsdFixed18) / 1e18;
    expect(usdMPerUsdt).toBeCloseTo(0.998997908595, 9);
    expect(usdtPerUsdM).toBeCloseTo(1 / usdMPerUsdt, 9);
    expect(price).toBeCloseTo(usdtPerUsdM * 0.99888241, 9);
    expect(fixed18ToDecimal(result.priceUsdFixed18)).toMatch(/^0\.9998/);
  });

  it('rejects invalid tick, decimals, answer, and unsupported fixed-point boundaries', () => {
    expect(() => tickRatioFixed(887_273)).toThrow('outside the supported range');
    expect(() => humanRatioFromTickFixed(0, 6, 43)).toThrow('Unsupported token decimals');
    expect(() => calculateCUsdCompositePriceFixed18(0, 6, 18, 0n, 8)).toThrow('must be positive');
    expect(() => calculateCUsdCompositePriceFixed18(0, 6, 18, 100n, 37)).toThrow('Unsupported token decimals');
  });

  it('parses only plain decimal notionals and preserves 18 decimal places', () => {
    expect(parseUsdNotional('12.000000000000000001')).toBe(12n * 10n ** 18n + 1n);
    expect(() => parseUsdNotional('1e3')).toThrow('Invalid USD notional');
    expect(() => parseUsdNotional('0')).toThrow('positive');
    expect(() => parseUsdNotional('1.0000000000000000001')).toThrow('Invalid USD notional');
  });

  it('computes initialized observation age across uint32 timestamp wrap', () => {
    expect(ageOfObservation(4_294_967_300, 4_294_967_250)).toBe(50);
    expect(ageOfObservation(100, 200)).toBe(4_294_967_196);
  });
});

describe('cUSD/USDm composite activation policy', () => {
  it('rejects invalid strict freshness configuration before any RPC access', async () => {
    const call = vi.fn();
    await expect(readCeloCusdCompositeValuation({
      provider: { call } as any,
      chainlinkReader: {} as any,
      chainlinkFeed: feed,
      policy: approvedPolicy(),
      maxAgeMs: 0,
    })).resolves.toMatchObject({
      available: false,
      reasons: ['Strict valuation maximum age is invalid'],
    });
    expect(call).not.toHaveBeenCalled();
  });

  it('is disabled by default and reports missing approval and exposure gates', () => {
    const blockers = getCUsdCompositeActivationBlockers(
      { ...DEFAULT_CUSD_COMPOSITE_ACTIVATION_POLICY, requiredDepthNotionalsUsd: [] },
      undefined,
    );

    expect(blockers).toContain('composite authority is disabled');
    expect(blockers).toContain('single-authority risk approval is missing');
    expect(blockers).toContain('maximum supported exposure notional is not configured');
    expect(blockers).toContain('the approved Celo USDT/USD Chainlink quorum feed is unavailable or mismatched');
  });

  it('accepts a complete policy only for the fixed verified feed identity', () => {
    expect(getCUsdCompositeActivationBlockers(approvedPolicy(), feed)).toEqual([]);
    expect(getCUsdCompositeActivationBlockers(approvedPolicy(), {
      ...feed,
      address: '0x0000000000000000000000000000000000000001',
    })).toContain('the approved Celo USDT/USD Chainlink quorum feed is unavailable or mismatched');
  });

  it('rejects notionals above the approved maximum and invalid limits', () => {
    expect(getCUsdCompositeActivationBlockers({
      ...approvedPolicy(),
      requiredDepthNotionalsUsd: ['10001'],
    }, feed)).toContain('a required depth notional exceeds the configured maximum');
    expect(getCUsdCompositeActivationBlockers({
      ...approvedPolicy(),
      maxExecutionCostBps: null,
    }, feed)).toContain('maximum execution-cost basis points are not configured');
  });

  it('fails closed without making RPC calls when activation gates are incomplete', async () => {
    const call = vi.fn();
    const result = await readCeloCusdCompositeValuation({
      provider: { call } as never,
      chainlinkReader: {} as never,
      chainlinkFeed: feed,
      policy: {
        ...approvedPolicy(),
        stagingIntegrationVerified: false,
      },
    });

    expect(result).toMatchObject({ available: false });
    expect(result.available ? [] : result.reasons).toContain('staging integration is not verified');
    expect(call).not.toHaveBeenCalled();
  });

  it('rejects a wrong network before attempting contract reads', async () => {
    const rpc = {
      send: vi.fn().mockResolvedValue('0x1'),
    };
    const result = await readCeloCusdCompositeValuation({
      provider: { call: async (run: (provider: typeof rpc) => Promise<unknown>) => run(rpc) } as never,
      chainlinkReader: {} as never,
      chainlinkFeed: feed,
      policy: approvedPolicy(),
    });

    expect(result).toMatchObject({
      available: false,
      reasons: ['Wrong network: expected 42220, received 1'],
    });
  });
});
