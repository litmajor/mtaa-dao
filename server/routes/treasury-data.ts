/**
 * Treasury Data API Routes
 * 
 * Provides real-time treasury information from smart contracts
 * - Fetches token holdings from MultiAssetVault
 * - Gets governance weight from MtaaGovernance
 * - Tracks budget and expenses
 * - Real-time balance updates via WebSocket
 * 
 * Endpoints:
 * - GET /api/treasury/data/:daoId - Fetch current treasury state
 * - GET /api/treasury/holdings/:daoId - Token holdings breakdown
 * - GET /api/treasury/budget/:daoId - Budget status and expenses
 * - GET /api/treasury/governance/:daoId - Governance metrics
 * - GET /api/treasury/history/:daoId - Historical transactions
 */

import express, { type Request, type Response } from 'express';
import { ethers } from 'ethers';
import { isAuthenticated } from '../auth';
import { logger } from '../utils/logger';
import { db } from '../db';
import { daoMemberships } from '../../shared/schema';
import { eq, and } from 'drizzle-orm';
import { priceOracle } from '../services/priceOracle';

const router = express.Router();

// ============ CONTRACT INTERFACES ============

/**
 * MultiAssetVault ABI (partial - read-only methods)
 * Deployed at: process.env.MULTI_ASSET_VAULT_ADDRESS
 */
const MULTI_ASSET_VAULT_ABI = [
  'function balanceOf(address account) external view returns (uint256)',
  'function totalSupply() external view returns (uint256)',
  'function getAssets() external view returns (tuple(address,string,uint8,uint256,bool,uint256)[])',
  'function getTotalValueLocked() external view returns (uint256)',
  'function getAssetBalance(address asset) external view returns (uint256)',
];

/**
 * MtaaGovernance ABI (partial - read-only methods)
 * Deployed at: process.env.MTAA_GOVERNANCE_ADDRESS
 */
const MTAA_GOVERNANCE_ABI = [
  'function balanceOf(address account) external view returns (uint256)',
  'function totalSupply() external view returns (uint256)',
  'function votingWeight(address account) external view returns (uint256)',
];

/**
 * ERC20 Token ABI (partial - read-only)
 */
const ERC20_ABI = [
  'function balanceOf(address) view returns (uint256)',
  'function decimals() view returns (uint8)',
  'function symbol() view returns (string)',
  'function name() view returns (string)',
];

// ============ TYPES ============

interface TokenHolding {
  symbol: string;
  name: string;
  amount: number;
  value: number;
  allocation: number;
  decimals: number;
  address: string;
  priced?: boolean;
  valuationNote?: string;
}

interface TreasuryData {
  totalAssets: number;
  tokenHoldings: TokenHolding[];
  governanceWeight: number;
  monthlyBudget: number;
  spentThisMonth: number;
  lastUpdated: string;
  daoId: string;
  valuationStatus: 'healthy' | 'degraded' | 'unavailable';
  valuationIssues: string[];
}

interface ExpenseRecord {
  id: string;
  name: string;
  amount: number;
  date: string;
  category: 'grants' | 'marketing' | 'infrastructure' | 'audit' | 'other';
  approvedBy?: string;
}

// ============ HELPER FUNCTIONS ============

/**
 * Get provider for configured RPC
 */
function getProvider(): ethers.Provider {
  const rpcUrl = process.env.RPC_URL || process.env.CELO_RPC_URL || 'https://alfajores-forno.celo-testnet.org';
  return new ethers.JsonRpcProvider(rpcUrl);
}

function buildUnavailableTreasuryData(daoId: string, reason: string): Partial<TreasuryData> {
  return {
    totalAssets: 0,
    tokenHoldings: [],
    governanceWeight: 0,
    lastUpdated: new Date().toISOString(),
    daoId,
    valuationStatus: 'unavailable',
    valuationIssues: [reason],
  };
}

/**
 * Fetch real treasury data from smart contracts (fail-closed: never returns mock figures)
 */
async function fetchTreasuryFromContract(daoId: string): Promise<Partial<TreasuryData>> {
  try {
    const provider = getProvider();

    const vaultAddress = process.env.MULTI_ASSET_VAULT_ADDRESS;
    const governanceAddress = process.env.MTAA_GOVERNANCE_ADDRESS;

    if (!vaultAddress || !governanceAddress) {
      logger.warn('[Treasury] Contract addresses not configured; returning unavailable status.');
      return buildUnavailableTreasuryData(daoId, 'On-chain MultiAssetVault or governance contract address is not configured.');
    }

    // ✅ Verify contract bytecode exists
    const vaultCode = await provider.getCode(vaultAddress);
    if (vaultCode === '0x') {
      logger.warn(`[Treasury] No contract at ${vaultAddress}; returning unavailable status.`);
      return buildUnavailableTreasuryData(daoId, `No deployed contract bytecode found at ${vaultAddress}.`);
    }

    const vaultContract = new ethers.Contract(vaultAddress, MULTI_ASSET_VAULT_ABI, provider);
    const governanceContract = new ethers.Contract(governanceAddress, MTAA_GOVERNANCE_ABI, provider);

    const valuationIssues: string[] = [];

    // Fetch data in parallel without hardcoded numeric fallbacks
    const [totalAssetsRaw, holdingsResult, governanceWeight] = await Promise.all([
      vaultContract.getTotalValueLocked().catch((err: any) => {
        valuationIssues.push(`Vault TVL read failed: ${err?.message || 'RPC error'}`);
        return null;
      }),
      fetchTokenHoldings(vaultContract),
      fetchGovernanceWeight(governanceContract, vaultAddress),
    ]);

    valuationIssues.push(...holdingsResult.issues);

    const holdingsTotalUsd = holdingsResult.holdings.reduce((sum, h) => sum + h.value, 0);
    const treasuryUSD =
      totalAssetsRaw !== null
        ? Number(ethers.formatUnits(totalAssetsRaw, 8))
        : holdingsTotalUsd;

    const valuationStatus: TreasuryData['valuationStatus'] =
      valuationIssues.length > 0
        ? holdingsResult.holdings.length === 0 && totalAssetsRaw === null
          ? 'unavailable'
          : 'degraded'
        : 'healthy';

    return {
      totalAssets: Number.isFinite(treasuryUSD) ? treasuryUSD : 0,
      tokenHoldings: holdingsResult.holdings,
      governanceWeight,
      lastUpdated: new Date().toISOString(),
      daoId,
      valuationStatus,
      valuationIssues,
    };
  } catch (error: any) {
    logger.error('[Treasury] Error fetching contract data:', error);
    return buildUnavailableTreasuryData(
      daoId,
      `Treasury contract query failed: ${error?.message || 'unknown RPC error'}`
    );
  }
}

/**
 * Fetch token holdings from MultiAssetVault
 */
async function fetchTokenHoldings(
  vaultContract: ethers.Contract
): Promise<{ holdings: TokenHolding[]; issues: string[] }> {
  const issues: string[] = [];
  try {
    const provider = getProvider();

    let rawAssets: any[] = [];
    if (typeof vaultContract.getAssets === 'function') {
      try {
        rawAssets = await vaultContract.getAssets();
      } catch (err: any) {
        issues.push(`Unable to read vault asset list: ${err?.message || 'RPC error'}`);
        rawAssets = [];
      }
    }

    const holdings: TokenHolding[] = [];
    let totalValue = 0;

    for (const assetObj of rawAssets) {
      const assetAddress: string =
        (assetObj && (assetObj.asset || assetObj.token || assetObj[0] || assetObj.address)) || '';

      if (!assetAddress) continue;

      let symbol = 'UNKNOWN';
      let name = 'Token';
      let decimals = 18;
      let rawAmount: any = null;

      try {
        if (typeof vaultContract.getAssetBalance === 'function') {
          rawAmount = await vaultContract.getAssetBalance(assetAddress).catch(() => null);
        }

        if (assetAddress && assetAddress !== '0x0000000000000000000000000000000000000000') {
          const tokenContract = new ethers.Contract(assetAddress, ERC20_ABI, provider);
          symbol = await tokenContract.symbol().catch(() => (assetObj && assetObj[1]) || symbol);
          name = await tokenContract.name().catch(() => name);
          decimals = await tokenContract.decimals().catch(() => decimals);
        }
      } catch (err) {
        logger.debug('[Treasury] Error reading token metadata:', { error: err });
      }

      if (rawAmount == null) {
        rawAmount = assetObj && (assetObj.balance || assetObj[3] || assetObj.amount) ? assetObj.balance || assetObj[3] || assetObj.amount : null;
      }

      const amount = rawAmount ? Number(ethers.formatUnits(rawAmount, decimals)) : 0;

      const circuit = priceOracle.getValuationCircuitStatus(symbol);
      const priceData = await priceOracle.getValuationPrice(symbol).catch(() => null);
      const priceUsd = priceData?.haircutPriceUsd ?? priceData?.priceUsd;
      const priced =
        Boolean(priceData) &&
        !circuit.frozen &&
        priceUsd !== undefined &&
        Number.isFinite(priceUsd) &&
        priceUsd > 0;

      if (!priced) {
        const note = circuit.frozen
          ? `${symbol}: oracle circuit breaker frozen`
          : `${symbol}: valuation oracle quorum unavailable`;
        issues.push(note);
        holdings.push({
          symbol,
          name,
          amount,
          value: 0,
          allocation: 0,
          decimals,
          address: assetAddress,
          priced: false,
          valuationNote: note,
        });
        continue;
      }

      const value = amount * priceUsd!;
      holdings.push({
        symbol,
        name,
        amount,
        value,
        allocation: 0,
        decimals,
        address: assetAddress,
        priced: true,
      });

      totalValue += value;
    }

    for (const h of holdings) {
      h.allocation = totalValue > 0 ? (h.value / totalValue) * 100 : 0;
    }

    return { holdings, issues };
  } catch (error: any) {
    logger.error('[Treasury] Error fetching token holdings:', error);
    return {
      holdings: [],
      issues: [`Token holdings query failed: ${error?.message || 'unknown error'}`],
    };
  }
}

/**
 * Fetch governance weight from MtaaGovernance contract
 */
async function fetchGovernanceWeight(governanceContract: ethers.Contract, vaultAddress?: string): Promise<number> {
  try {
    // If the contract exposes totalSupply and balanceOf, compute treasury share
    if (typeof governanceContract.totalSupply === 'function' && typeof governanceContract.balanceOf === 'function') {
      try {
        const [supplyBn, balanceBn] = await Promise.all([
          governanceContract.totalSupply().catch(() => null),
          vaultAddress ? governanceContract.balanceOf(vaultAddress).catch(() => null) : Promise.resolve(null),
        ]);

        if (supplyBn && balanceBn) {
          // Assume 18 decimals for governance token; adjust if token differs
          const totalSupply = parseFloat(ethers.formatUnits(supplyBn, 18));
          const vaultBalance = parseFloat(ethers.formatUnits(balanceBn, 18));
          if (totalSupply > 0) return (vaultBalance / totalSupply) * 100;
        }
      } catch (err) {
        logger.debug('[Treasury] governance weight direct calc failed:', { error: err });
      }
    }

    // Fallback: if contract provides votingWeight(address) use it
    if (vaultAddress && typeof governanceContract.votingWeight === 'function') {
      try {
        const weightBn = await governanceContract.votingWeight(vaultAddress).catch(() => null);
        if (weightBn) {
          // votingWeight semantics may vary; return as-is or normalized
          const val = parseFloat(ethers.formatUnits(weightBn, 18));
          return val;
        }
      } catch (err) {
        logger.debug('[Treasury] governance votingWeight call failed:', { error: err });
      }
    }

    return 0;
  } catch (error) {
    logger.error('[Treasury] Error fetching governance weight:', error);
    return 0;
  }
}

/**
 * Fetch budget records (fail-closed zero until dedicated DAO budget ledger exists)
 */
async function fetchBudgetData(_daoId: string): Promise<{ budget: number; spent: number; expenses: ExpenseRecord[] }> {
  return {
    budget: 0,
    spent: 0,
    expenses: [],
  };
}

// ============ ROUTES ============

/**
 * GET /api/treasury/data/:daoId
 * Get complete treasury state for a DAO
 */
router.get('/data/:daoId', isAuthenticated, async (req: any, res: Response) => {
  try {
    const { daoId } = req.params;
    const userId = req.user?.id;

    // Verify DAO membership
    const membership = await db
      .select()
      .from(daoMemberships)
      .where(and(eq(daoMemberships.userId, userId), eq(daoMemberships.daoId, daoId as any)))
      .limit(1);

    if (!membership.length) {
      return res.status(403).json({
        error: 'Access denied',
        message: 'You are not a member of this DAO',
      });
    }

    // Fetch treasury data from contracts
    const treasuryData = await fetchTreasuryFromContract(daoId);

    // Fetch budget data from database
    const budgetData = await fetchBudgetData(daoId);

    // Combine results
    const result: TreasuryData = {
      totalAssets: treasuryData.totalAssets || 0,
      tokenHoldings: treasuryData.tokenHoldings || [],
      governanceWeight: treasuryData.governanceWeight || 0,
      monthlyBudget: budgetData.budget,
      spentThisMonth: budgetData.spent,
      lastUpdated: treasuryData.lastUpdated || new Date().toISOString(),
      daoId,
      valuationStatus: treasuryData.valuationStatus ?? 'unavailable',
      valuationIssues: treasuryData.valuationIssues ?? [],
    };

    return res.json({
      success: true,
      data: result,
    });
  } catch (error: any) {
    logger.error('[Treasury] Error fetching treasury data:', error);
    return res.status(500).json({
      error: 'Failed to fetch treasury data',
      message: error.message,
    });
  }
});

/**
 * GET /api/treasury/holdings/:daoId
 * Get detailed token holdings breakdown
 */
router.get('/holdings/:daoId', isAuthenticated, async (req: any, res: Response) => {
  try {
    const { daoId } = req.params;
    const userId = req.user?.id;

    // Verify DAO membership
    const membership = await db
      .select()
      .from(daoMemberships)
      .where(and(eq(daoMemberships.userId, userId), eq(daoMemberships.daoId, daoId as any)))
      .limit(1);

    if (!membership.length) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const treasuryData = await fetchTreasuryFromContract(daoId);

    return res.json({
      success: true,
      data: treasuryData.tokenHoldings || [],
    });
  } catch (error: any) {
    logger.error('[Treasury] Error fetching holdings:', error);
    return res.status(500).json({ error: error.message });
  }
});

/**
 * GET /api/treasury/budget/:daoId
 * Get budget status and recent expenses
 */
router.get('/budget/:daoId', isAuthenticated, async (req: any, res: Response) => {
  try {
    const { daoId } = req.params;
    const userId = req.user?.id;

    // Verify DAO membership
    const membership = await db
      .select()
      .from(daoMemberships)
      .where(and(eq(daoMemberships.userId, userId), eq(daoMemberships.daoId, daoId as any)))
      .limit(1);

    if (!membership.length) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const budgetData = await fetchBudgetData(daoId);

    return res.json({
      success: true,
      data: {
        monthlyBudget: budgetData.budget,
        spentThisMonth: budgetData.spent,
        remaining: budgetData.budget - budgetData.spent,
        usagePercentage: budgetData.budget > 0 ? (budgetData.spent / budgetData.budget) * 100 : 0,
        expenses: budgetData.expenses,
      },
    });
  } catch (error: any) {
    logger.error('[Treasury] Error fetching budget:', error);
    return res.status(500).json({ error: error.message });
  }
});

/**
 * GET /api/treasury/governance/:daoId
 * Get governance metrics
 */
router.get('/governance/:daoId', isAuthenticated, async (req: any, res: Response) => {
  try {
    const { daoId } = req.params;
    const userId = req.user?.id;

    // Verify DAO membership
    const membership = await db
      .select()
      .from(daoMemberships)
      .where(and(eq(daoMemberships.userId, userId), eq(daoMemberships.daoId, daoId as any)))
      .limit(1);

    if (!membership.length) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const treasuryData = await fetchTreasuryFromContract(daoId);

    return res.json({
      success: true,
      data: {
        governanceWeight: treasuryData.governanceWeight,
        votingPower: (treasuryData.governanceWeight || 0) * 100, // Multiply by total votes
        delegatedVotes: 0, // TODO: Fetch from contract
        activeProposals: 0, // TODO: Query from database
      },
    });
  } catch (error: any) {
    logger.error('[Treasury] Error fetching governance:', error);
    return res.status(500).json({ error: error.message });
  }
});

/**
 * GET /api/treasury/health/:daoId
 * Get treasury health metrics and alerts
 */
router.get('/health/:daoId', isAuthenticated, async (req: any, res: Response) => {
  try {
    const { daoId } = req.params;
    const userId = req.user?.id;

    // Verify DAO membership
    const membership = await db
      .select()
      .from(daoMemberships)
      .where(and(eq(daoMemberships.userId, userId), eq(daoMemberships.daoId, daoId as any)))
      .limit(1);

    if (!membership.length) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const treasuryData = await fetchTreasuryFromContract(daoId);
    const budgetData = await fetchBudgetData(daoId);

    const budgetUsage = budgetData.budget > 0 ? (budgetData.spent / budgetData.budget) * 100 : 0;
    const alerts: Array<{ severity: 'high' | 'medium' | 'low'; message: string }> = [];

    if (treasuryData.valuationStatus !== 'healthy') {
      alerts.push({
        severity: 'high',
        message: treasuryData.valuationIssues?.[0] || 'Treasury oracle valuation degraded',
      });
    }

    if (budgetUsage > 90) {
      alerts.push({ severity: 'high', message: 'Budget usage exceeds 90%' });
    } else if (budgetUsage > 70) {
      alerts.push({ severity: 'medium', message: 'Budget usage over 70%' });
    }

    const allocations = (treasuryData.tokenHoldings || []).map((h) => h.allocation);
    const topAllocation = allocations.length > 0 ? Math.max(...allocations) : 0;
    if (topAllocation > 80) {
      alerts.push({ severity: 'medium', message: 'Treasury is concentrated in one asset' });
    }

    return res.json({
      success: true,
      data: {
        healthScore: Math.max(
          0,
          100 -
            budgetUsage +
            (topAllocation > 80 ? -10 : 0) +
            (treasuryData.valuationStatus === 'unavailable' ? -40 : treasuryData.valuationStatus === 'degraded' ? -20 : 0)
        ),
        alerts,
        valuationStatus: treasuryData.valuationStatus ?? 'unavailable',
        valuationIssues: treasuryData.valuationIssues ?? [],
        lastChecked: new Date().toISOString(),
      },
    });
  } catch (error: any) {
    logger.error('[Treasury] Error fetching health:', error);
    return res.status(500).json({ error: error.message });
  }
});

export default router;
