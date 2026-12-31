/**
 * Server-side Treasury Intelligence Service
 * 
 * Replicates client-side logic for server consumption.
 * Integrates with real database and price feeds.
 */

import type { DAOType, TreasuryAsset, DAOTreasury, ChainType } from '@/types/treasury';
import {
  getFinancialAssetPrice,
  type FinancialPriceData,
} from './price.service';
import {
  CUSD_COMPOSITE_AUTHORITY_ID,
  CUSD_COMPOSITE_IDENTITY,
} from './cusdCompositeValuationAuthority';
import {
  addDecimalStrings,
  decimalStringToFiniteNumber,
  multiplyDecimalStrings,
} from './exactDecimal';

const ASSET_CLASS_MAP: Record<string, string> = {
  'CUSD': 'stable', 'USDM': 'stable', 'USDC': 'stable', 'USDT': 'stable', 'DAI': 'stable',
  'CELO': 'volatile', 'ETH': 'volatile', 'BTC': 'volatile',
  'cGLD': 'governance', 'GOV': 'governance',
  'aUSDC': 'vault', 'aDAI': 'vault'
};

const RISK_LEVELS: Record<string, string> = {
  'stable': 'low',
  'volatile': 'high',
  'governance': 'medium',
  'yield': 'medium',
  'derivative': 'very-high',
  'lp': 'medium',
  'vault': 'low',
  'nft': 'very-high',
  'wrapped': 'medium',
  'exotic': 'very-high'
};

/**
 * Classify asset from treasury
 */
type TreasuryAssetLike = TreasuryAsset & {
  amount?: string | number;
  balance?: string | number;
  tokenAddress?: string;
};

function isAuthoritativeFinancialPrice(value: unknown): value is FinancialPriceData {
  if (!value || typeof value !== 'object') return false;
  const price = value as FinancialPriceData;
  const sources = Array.isArray(price.sourcesUsed) ? price.sourcesUsed : [];
  const isComposite = typeof price.symbol === 'string' &&
    price.symbol.trim().toUpperCase() === 'CUSD' &&
    price.authorityId === CUSD_COMPOSITE_AUTHORITY_ID &&
    price.sourceIdentity === `strict-authority:${CUSD_COMPOSITE_AUTHORITY_ID}` &&
    sources.length === 1 &&
    sources[0] === 'cusd-composite' &&
    typeof price.priceUsdExact === 'string' &&
    decimalStringToFiniteNumber(price.priceUsdExact) === price.priceUsd &&
    Array.isArray(price.sourceDependencies) &&
    price.sourceDependencies.includes('authority:celo-usdm-usdt-twap-chainlink') &&
    price.sourceDependencies.includes('pool:0x5dc631ad6c26bea1a59fbf2c2680cf3df43d249f') &&
    price.sourceDependencies.includes('chainlink-feed:0x5e37af40a7a344ec9b03ccd34a250f3da9a20b02');
  const isStrictQuorum = typeof price.sourceIdentity === 'string' &&
    price.sourceIdentity.startsWith('strict-quorum:');
  return price.availability === 'available' &&
    typeof price.priceUsd === 'number' &&
    Number.isFinite(price.priceUsd) &&
    price.priceUsd > 0 &&
    price.observedAt instanceof Date &&
    Number.isFinite(price.observedAt.getTime()) &&
    typeof price.maxAgeMs === 'number' &&
    Number.isFinite(price.maxAgeMs) &&
    price.maxAgeMs > 0 &&
    Date.now() - price.observedAt.getTime() >= 0 &&
    Date.now() - price.observedAt.getTime() <= price.maxAgeMs &&
    (isStrictQuorum || isComposite) &&
    typeof price.policyVersion === 'string' &&
    price.policyVersion.startsWith('strict-v1:') &&
    sources.length > 0;
}

export async function classifyAsset(
  asset: TreasuryAssetLike,
  approvedPrice?: FinancialPriceData
) {
  const assetClass = ASSET_CLASS_MAP[asset.symbol.trim().toUpperCase()] || 'exotic';
  const risk = RISK_LEVELS[assetClass] || 'medium';
  const rawAmount = asset.amount ?? asset.balance ?? '0';
  const amountString = String(rawAmount).trim();
  const amountNumber = decimalStringToFiniteNumber(amountString);
  const validAmount = amountString.length > 0 && amountNumber !== null && amountNumber >= 0;

  const price = isAuthoritativeFinancialPrice(approvedPrice)
    ? approvedPrice
    : await getFinancialAssetPrice(asset.symbol);
  const priceUsd = price.priceUsd;
  const validPrice = isAuthoritativeFinancialPrice(price) &&
    (
      price.authorityId !== CUSD_COMPOSITE_AUTHORITY_ID ||
      asset.tokenAddress?.toLowerCase() === CUSD_COMPOSITE_IDENTITY.assetAddress.toLowerCase()
    ) &&
    typeof priceUsd === 'number' &&
    Number.isFinite(priceUsd) &&
    priceUsd > 0;
  const priceUsdExact = validPrice
    ? (price.priceUsdExact ?? String(priceUsd))
    : null;
  let usdValueExact: string | null = null;
  if (validAmount && validPrice && priceUsdExact) {
    try {
      usdValueExact = multiplyDecimalStrings(amountString, priceUsdExact);
    } catch {
      usdValueExact = null;
    }
  }
  const usdValue = usdValueExact === null ? null : decimalStringToFiniteNumber(usdValueExact);
  const safeUsdValue = usdValue !== null && Number.isFinite(usdValue) ? usdValue : null;
  const valuationAvailable = safeUsdValue !== null;

  return {
    symbol: asset.symbol,
    chain: asset.chain,
    tokenAddress: asset.tokenAddress ?? null,
    rawAmount,
    decimals: asset.decimals,
    assetClass,
    riskProfile: risk,
    usdValue: safeUsdValue,
    usdValueExact,
    priceUsdExact: validPrice ? priceUsdExact : null,
    currentPrice: price.priceUsd,
    priceSource: price.sourceIdentity,
    priceObservedAt: price.observedAt?.toISOString() ?? null,
    pricePolicyVersion: price.policyVersion,
    priceDependencies: price.sourceDependencies,
    priceSourcesUsed: price.sourcesUsed,
    priceSourcesRejected: price.rejectedSources,
    valuationStatus: valuationAvailable ? 'available' : 'unavailable',
    valuationReason: !validAmount
      ? 'Invalid raw token amount'
      : validPrice
        ? (valuationAvailable ? undefined : 'Calculated USD value is invalid')
        : price.reason ?? (price.availability === 'available'
          ? 'Price is not an approved strict financial valuation'
          : 'USD price unavailable'),
    strategyEligible: assetClass !== 'nft' && assetClass !== 'exotic',
    yieldCapable: ['stable', 'volatile', 'wrapped'].includes(assetClass),
    liquidityDepth: assetClass === 'stable' || assetClass === 'volatile' ? 'deep' : 'moderate',
    volatilityScore: assetClass === 'volatile' ? 75 : assetClass === 'stable' ? 2 : 30,
  };
}

/**
 * Analyze treasury behavior based on composition
 */
export async function analyzeTreasuryBehavior(
  treasury: DAOTreasury,
  classifications: any[]
) {
  const pricedClassifications = classifications.filter(c =>
    c.valuationStatus !== 'unavailable' && Number.isFinite(c.usdValue)
  );
  const valuationComplete = pricedClassifications.length === classifications.length;
  const exactValue = (classification: any): string =>
    typeof classification.usdValueExact === 'string'
      ? classification.usdValueExact
      : String(classification.usdValue);
  const sumExact = (items: any[]): string => items.reduce(
    (sum: string, classification: any) => addDecimalStrings(sum, exactValue(classification)),
    '0',
  );
  const stableValueExact = sumExact(pricedClassifications.filter((c) => c.assetClass === 'stable'));
  const volatileValueExact = sumExact(pricedClassifications.filter((c) => c.assetClass === 'volatile'));
  const yieldValueExact = sumExact(
    pricedClassifications.filter((c) => ['yield', 'lp', 'vault'].includes(c.assetClass)),
  );
  const totalValueExact = addDecimalStrings(
    addDecimalStrings(stableValueExact, volatileValueExact),
    yieldValueExact,
  );
  const stableValue = decimalStringToFiniteNumber(stableValueExact) ?? 0;
  const volatileValue = decimalStringToFiniteNumber(volatileValueExact) ?? 0;
  const yieldValue = decimalStringToFiniteNumber(yieldValueExact) ?? 0;
  const totalValue = decimalStringToFiniteNumber(totalValueExact) ?? 0;
  const stablePercent = totalValue > 0 ? (stableValue / totalValue) * 100 : 0;
  const volatilePercent = totalValue > 0 ? (volatileValue / totalValue) * 100 : 0;
  const yieldPercent = totalValue > 0 ? (yieldValue / totalValue) * 100 : 0;
  const allocationScope = valuationComplete ? '' : ' among priced assets only';

  // Determine mode based on composition
  let mode = 'unknown';
  if (valuationComplete) {
    if (stablePercent > 70) mode = 'conservative';
    else if (volatilePercent > 40) mode = 'aggressive';
    else mode = 'balanced';
  }

  // Short-term DAOs should be distributive, others accumulative
  const isShortTerm = treasury.daoType === 'shortTerm';
  const distributionMode = isShortTerm ? 'distributive' : 'accumulative';

  return {
    mode: distributionMode,
    aggressiveness: mode,
    confidence: valuationComplete ? 85 : 40,
    valuationComplete,
    pricedAssetCount: pricedClassifications.length,
    unpricedAssetCount: classifications.length - pricedClassifications.length,
    stableValueExact,
    volatileValueExact,
    yieldValueExact,
    totalValueExact,
    stablePercent,
    volatilePercent,
    yieldPercent,
    indicators: [
      `${stablePercent.toFixed(1)}% stable assets${allocationScope}`,
      `${volatilePercent.toFixed(1)}% volatile exposure${allocationScope}`,
      `${yieldPercent.toFixed(1)}% yield-generating${allocationScope}`,
    ],
    recommendations: [
      valuationComplete && volatilePercent > 60 ? 'Consider reducing volatile exposure' : null,
      valuationComplete && stablePercent < 30 ? 'Low stable asset backing - enhance with stablecoins' : null,
      valuationComplete && yieldPercent === 0 && totalValue > 1000 ? 'Activate yield strategies for growth' : null,
    ].filter(Boolean),
    riskLevel: valuationComplete ? (volatilePercent > 60 ? 'high' : 'medium') : 'unknown'
  };
}

/**
 * Normalize cross-chain state
 */
export async function normalizeCrossChainState(
  treasury: DAOTreasury,
  classifications: any[]
) {
  const exposureByChain: Record<string, any> = {};
  const exposureByAssetClass: Record<string, any> = {};
  const chains = [...new Set(classifications.map(c => c.chain))];
  const isPriced = (classification: any) =>
    classification.valuationStatus !== 'unavailable' &&
    typeof classification.usdValue === 'number' &&
    Number.isFinite(classification.usdValue);
  const pricedClassifications = classifications.filter(isPriced);
  const unpricedClassifications = classifications.filter((classification: any) => !isPriced(classification));
  const valuationComplete = unpricedClassifications.length === 0;
  const exactValue = (asset: any): string => typeof asset.usdValueExact === 'string'
    ? asset.usdValueExact
    : String(asset.usdValue);
  const sumExact = (assets: any[]): string => assets.reduce(
    (sum: string, asset: any) => addDecimalStrings(sum, exactValue(asset)),
    '0',
  );
  const pricedSubtotalUSDExact = sumExact(pricedClassifications);
  const pricedSubtotalUSD = decimalStringToFiniteNumber(pricedSubtotalUSDExact) ?? 0;
  const totalValueUSDExact = valuationComplete ? pricedSubtotalUSDExact : null;
  const totalValueUSD = totalValueUSDExact === null
    ? null
    : decimalStringToFiniteNumber(totalValueUSDExact);

  // Track by chain
  for (const chain of chains) {
    const chainAssets = classifications.filter(c => c.chain === chain);
    const pricedChainAssets = chainAssets.filter(isPriced);
    const chainValueExact = sumExact(pricedChainAssets);
    const chainValue = decimalStringToFiniteNumber(chainValueExact) ?? 0;

    exposureByChain[chain] = {
      usdValue: chainValue,
      usdValueExact: chainValueExact,
      assetCount: chainAssets.length,
      pricedAssetCount: pricedChainAssets.length,
      unpricedAssetCount: chainAssets.length - pricedChainAssets.length,
      dominantAssetClass: chainAssets.length > 0 ? chainAssets[0].assetClass : 'unknown',
      governanceWeightContribution: 0, // Will calculate later
    };
  }

  // Track by asset class
  const classes = [...new Set(classifications.map(c => c.assetClass))];
  for (const assetClass of classes) {
    const classAssets = classifications.filter(c => c.assetClass === assetClass);
    const pricedClassAssets = classAssets.filter(isPriced);
    const classValueExact = sumExact(pricedClassAssets);
    const classValue = decimalStringToFiniteNumber(classValueExact) ?? 0;

    exposureByAssetClass[assetClass] = {
      usdValue: classValue,
      usdValueExact: classValueExact,
      assetCount: classAssets.length,
      pricedAssetCount: pricedClassAssets.length,
      unpricedAssetCount: classAssets.length - pricedClassAssets.length,
      chains: [...new Set(classAssets.map(a => a.chain))],
      governanceWeightContribution: 0,
    };
  }

  // Calculate percentages
  const stableExposure = pricedSubtotalUSD > 0
    ? ((exposureByAssetClass['stable']?.usdValue || 0) / pricedSubtotalUSD) * 100
    : 0;
  const volatileExposure = pricedSubtotalUSD > 0
    ? ((exposureByAssetClass['volatile']?.usdValue || 0) / pricedSubtotalUSD) * 100
    : 0;
  const yieldExposure = pricedSubtotalUSD > 0
    ? ((exposureByAssetClass['vault']?.usdValue || 0) + (exposureByAssetClass['yield']?.usdValue || 0)) / pricedSubtotalUSD * 100
    : 0;

  // Calculate concentration
  const chainConcentration = pricedSubtotalUSD > 0
    ? Math.max(...Object.values(exposureByChain).map(c => c.usdValue)) / pricedSubtotalUSD
    : 0;
  const assetConcentration = pricedSubtotalUSD > 0
    ? Math.max(...pricedClassifications.map((c: any) => c.usdValue)) / pricedSubtotalUSD
    : 0;
  const largestChainValue = chains.length > 0
    ? Math.max(...Object.values(exposureByChain).map(c => c.usdValue))
    : 0;

  return {
    exposureByChain,
    exposureByAssetClass,
    valuationComplete,
    valuationStatus: valuationComplete ? 'complete' : pricedClassifications.length > 0 ? 'partial' : 'unavailable',
    allocationBasis: valuationComplete ? 'all-assets' : 'priced-assets-only',
    pricedAssetCount: pricedClassifications.length,
    unpricedAssetCount: unpricedClassifications.length,
    unpricedAssets: unpricedClassifications.map((asset: any) => ({
      symbol: asset.symbol,
      chain: asset.chain,
      tokenAddress: asset.tokenAddress,
      rawAmount: asset.rawAmount,
      decimals: asset.decimals,
      valuationStatus: asset.valuationStatus,
      sourceIdentity: asset.priceSource,
      observedAt: asset.priceObservedAt,
      policyVersion: asset.pricePolicyVersion,
      rejectedSources: asset.priceSourcesRejected,
      reason: asset.valuationReason ?? 'USD price unavailable',
    })),
    totalValueUSD: totalValueUSD === null ? null : Math.round(totalValueUSD * 100) / 100,
    totalValueUSDExact,
    pricedSubtotalUSD: pricedClassifications.length ? Math.round(pricedSubtotalUSD * 100) / 100 : null,
    pricedSubtotalUSDExact: pricedClassifications.length ? pricedSubtotalUSDExact : null,
    stableExposure: Math.round(stableExposure * 100) / 100,
    volatileExposure: Math.round(volatileExposure * 100) / 100,
    yieldExposure: Math.round(yieldExposure * 100) / 100,
    chainConcentration: Math.round(chainConcentration * 10000) / 10000,
    assetConcentration: Math.round(assetConcentration * 10000) / 10000,
    isCriticallyFragmented: valuationComplete && chainConcentration > 0.9 && chains.length > 3,
    chainWithLargestShare: Object.entries(exposureByChain).sort((a, b) => b[1].usdValue - a[1].usdValue)[0]?.[0] || 'CELO',
    chainWithLargestSharePercent: pricedSubtotalUSD > 0
      ? Math.round(largestChainValue / pricedSubtotalUSD * 100)
      : 0,
  };
}

/**
 * Recommend governance formula based on treasury characteristics
 */
export function recommendGovernanceFormula(
  daoType: DAOType | string,
  behavior?: any,
  crossChainState?: any
) {
  const formulas: Record<string, any> = {
    free: {
      recommendedFormula: 'equal',
      rationale: 'Equal voting is fundamental for free DAOs - fair for all members',
      alternatives: [
        { formula: 'deposit', reason: 'If you want to reward early contributors' }
      ],
      supportedFactors: ['memberCount'],
      implementationNotes: 'Simplest and most democratic approach'
    },
    shortTerm: {
      recommendedFormula: 'equal',
      rationale: 'Equal voting prevents whale dominance in short-term funds',
      alternatives: [
        { formula: 'timeWeighted', reason: 'Reward early contributors' }
      ],
      supportedFactors: ['memberCount'],
      implementationNotes: 'Rotating membership benefits from equal weights'
    },
    collective: {
      recommendedFormula: 'timeWeighted',
      rationale: 'Time-weighted voting rewards commitment to collective savings',
      alternatives: [
        { formula: 'hybrid', reason: 'Balance deposit + time' },
        { formula: 'quadratic', reason: 'Reduce whale voting power' }
      ],
      supportedFactors: ['joinDate', 'depositAmount', 'memberCount'],
      implementationNotes: 'Encourages long-term participation'
    },
    governance: {
      recommendedFormula: 'reputationWeighted',
      rationale: 'Experience matters in governance-focused DAOs',
      alternatives: [
        { formula: 'hybrid', reason: 'Balance reputation + deposit' },
        { formula: 'delegated', reason: 'For federated structures' }
      ],
      supportedFactors: ['reputation', 'delegationCapability'],
      implementationNotes: 'Weights experienced members more heavily'
    },
    meta: {
      recommendedFormula: 'hybrid',
      rationale: 'Meta DAOs need balanced multi-factor approach',
      alternatives: [
        { formula: 'reputationWeighted', reason: 'For federated governance' },
        { formula: 'custom', reason: 'Implement custom rules' }
      ],
      supportedFactors: ['depositAmount', 'joinDate', 'reputation', 'delegationCapability'],
      implementationNotes: 'Most flexible, supports delegation and multi-level governance'
    }
  };

  const normalizedKey = String(daoType || 'free');
  return formulas[normalizedKey] || formulas.free || formulas.collective;
}

/**
 * Generate comprehensive treasury intelligence summary
 */
export async function generateTreasuryIntelligence(
  treasury: DAOTreasury,
  priceData?: Record<string, FinancialPriceData | number | null>
) {
  // Classify all assets
  const classifications = await Promise.all(
    (treasury.assets || []).map((asset) => {
      const key = `${asset.symbol}-${asset.chain}`;
      const candidate = priceData?.[key];
      return classifyAsset(
        asset,
        isAuthoritativeFinancialPrice(candidate) ? candidate : undefined,
      );
    })
  );

  // Analyze behavior
  const behavior = await analyzeTreasuryBehavior(treasury, classifications);

  // Normalize cross-chain state
  const crossChainState = await normalizeCrossChainState(treasury, classifications);

  // Get governance recommendation
  const governanceFormula = recommendGovernanceFormula(
    treasury.daoType || 'free',
    behavior,
    crossChainState
  );

  // Calculate risks and opportunities
  const risks: string[] = [];
  const opportunities: string[] = [];
  const valuationComplete = crossChainState.valuationComplete;

  if (!valuationComplete) {
    risks.push(
      `${crossChainState.unpricedAssetCount} treasury asset(s) have no valid USD price; totals and allocations include priced assets only`
    );
  }
  if (valuationComplete && crossChainState.chainConcentration > 0.7) {
    risks.push(`High chain concentration at ${crossChainState.chainWithLargestSharePercent}% on ${crossChainState.chainWithLargestShare}`);
  }
  if (valuationComplete && crossChainState.volatileExposure > 60) {
    risks.push('Very high volatile asset exposure - treasury at risk in down markets');
    opportunities.push('Consider rebalancing toward stable assets');
  }
  if (classifications.some(c => c.assetClass === 'nft')) {
    risks.push('NFT holdings are illiquid and difficult to govern');
  }
  
  if (valuationComplete && crossChainState.stableExposure === 0 && classifications.length > 0) {
    risks.push('No stable asset backing - treasury is vulnerable');
  }
  if (
    valuationComplete &&
    crossChainState.totalValueUSD !== null &&
    crossChainState.totalValueUSD > 5000 &&
    crossChainState.yieldExposure === 0
  ) {
    opportunities.push('Treasury is large enough to enable yield strategies for additional returns');
  }
  if (valuationComplete && crossChainState.chainConcentration < 0.4 && Object.keys(crossChainState.exposureByChain).length > 2) {
    opportunities.push('Good cross-chain diversification - reduces single-chain risk');
  }

  // Determine health status
  let healthStatus = 'healthy';
  if (risks.length >= 2 || (valuationComplete && crossChainState.volatileExposure > 80)) {
    healthStatus = 'critical';
  } else if (risks.length === 1 || (valuationComplete && crossChainState.volatileExposure > 60)) {
    healthStatus = 'caution';
  }

  // Character mapping
  const characterMap: Record<string, string> = {
    free: 'conservative-minimal',
    shortTerm: 'conservative-distributive',
    collective: 'balanced-accumulative',
    governance: 'balanced-defensive',
    meta: 'sophisticated-active'
  };

  return {
    assetClassifications: classifications,
    assetClassBreakdown: {
      stable: classifications.filter(c => c.assetClass === 'stable').length,
      volatile: classifications.filter(c => c.assetClass === 'volatile').length,
      governance: classifications.filter(c => c.assetClass === 'governance').length,
      yield: classifications.filter(c => c.assetClass === 'yield').length,
      derivative: classifications.filter(c => c.assetClass === 'derivative').length,
      lp: classifications.filter(c => c.assetClass === 'lp').length,
      vault: classifications.filter(c => c.assetClass === 'vault').length,
      nft: classifications.filter(c => c.assetClass === 'nft').length,
      wrapped: classifications.filter(c => c.assetClass === 'wrapped').length,
      exotic: classifications.filter(c => c.assetClass === 'exotic').length,
    },
    behavior: {
      mode: behavior.mode,
      aggressiveness: behavior.aggressiveness,
      confidence: behavior.confidence,
      indicators: behavior.indicators,
      recommendations: behavior.recommendations,
      riskLevel: behavior.riskLevel
    },
    crossChainState,
    recommendedGovernanceFormula: governanceFormula.recommendedFormula,
    governanceWeightFactor: 0.6,
    risks,
    opportunities,
    semanticSummary: {
      treasuryCharacter: characterMap[treasury.daoType || 'free'],
      healthStatus,
      keyInsights: [
        `${treasury.daoType || 'free'} DAO with ${behavior.mode} treasury strategy`,
        `${crossChainState.stableExposure.toFixed(1)}% stable asset backing${valuationComplete ? '' : ' among priced assets only'}`,
        `${Object.keys(crossChainState.exposureByChain).length} chain${Object.keys(crossChainState.exposureByChain).length === 1 ? '' : 's'} supported`,
        valuationComplete
          ? `Treasury value: $${crossChainState.totalValueUSD?.toLocaleString()}`
          : crossChainState.pricedSubtotalUSD === null
            ? 'Treasury USD valuation unavailable'
            : `Priced treasury subtotal: $${crossChainState.pricedSubtotalUSD.toLocaleString()}`,
      ]
    }
  };
}
