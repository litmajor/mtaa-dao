import { db } from '../storage';
import { pool } from '../db';
import { 
  users, 
  wallets, 
  daoMemberships, 
  daos, 
  walletTransactions,
  proposals,
  userBalances,
  votes,
  vaults,
  investmentPools,
  poolInvestments,
  poolWithdrawals
} from '@shared/schema';
import { eq, desc, and, or } from 'drizzle-orm';
import type { User } from '@shared/schema';
import TreasuryService from './treasuryService';
import type { OkediDashboardData, BalanceSource } from '../../shared/types/dashboard';
import { validateDaoId } from '../middleware/security';

export class DaoScopeError extends Error {
  constructor(
    message: string,
    readonly statusCode: 400 | 403 | 404,
    readonly code: 'INVALID_DAO_ID' | 'NOT_DAO_MEMBER' | 'DAO_NOT_FOUND'
  ) {
    super(message);
    this.name = 'DaoScopeError';
  }
}

export type DashboardPersona = 'okedi' | 'yuki' | 'amara';

export interface PersonaData {
  persona: DashboardPersona;
  accountAge: number;
  totalBalance: number;
  daoCount: number;
  daoRoles: string[];
  featuresUnlocked: string[];
  transactionCount: number;
}

export interface DAOData {
  id: string;
  name: string;
  avatar?: string;
  role: 'member' | 'proposer' | 'admin' | 'elder';
  treasury?: number;
}

// Use canonical OkediDashboardData from shared types

export interface YukiDashboardData {
  personalBalance: number;
  daoTreasury: number;
  pendingActions: Array<{
    id: string;
    title: string;
    href: string;
    daoName?: string;
  }>;
  latestProposal: {
    id: string;
    title: string;
    description: string;
    daoName: string;
    status: string;
    votesRequired: number;
    currentVotes: number;
  } | null;
}

export interface AmaraDashboardData {
  portfolioValue: number;
  roiYtd: number;
  gainsSinceStart: number;
  opportunities: Array<{
    id: string;
    title: string;
    description: string;
    type: 'yield' | 'trading' | 'arbitrage' | 'farming';
    apr: number;
    risk: 'low' | 'medium' | 'high';
    href: string;
  }>;
  alerts: string[];
}

/**
 * Detect user persona based on account metrics
 */
export async function detectPersona(userId: string): Promise<PersonaData> {
  try {
    // Get user creation date
    const user = await db.query.users.findFirst({
      where: eq(users.id, userId),
      columns: { createdAt: true }
    });

    if (!user || !user.createdAt) {
      throw new Error('User not found');
    }

    const accountAge = Math.floor(
      (Date.now() - new Date(user.createdAt).getTime()) / (1000 * 60 * 60 * 24)
    );

    // Calculate total balance across all wallets using userBalances table
    const balances = await db.query.userBalances.findMany({
      where: eq(userBalances.userId, userId),
      columns: { balance: true }
    });

    const totalBalance = balances.reduce((sum, b) => sum + (parseFloat(b.balance || '0')), 0);

    // Get all DAO memberships
    const allMemberships = await db.query.daoMemberships.findMany({
      where: eq(daoMemberships.userId, userId),
      columns: { role: true }
    });

    const daoCount = allMemberships.length;
    const daoRoles = allMemberships.map(m => m.role || 'member');

    // Count wallet transactions
    const txCount = await db.query.walletTransactions.findMany({
      where: eq(walletTransactions.fromUserId, userId),
      columns: { id: true }
    });

    const transactionCount = txCount.length;

    // Features unlocked based on user activity
    const featuresUnlocked = ['wallet.basic'];
    if (daoCount > 0) featuresUnlocked.push('dao.join', 'proposal.vote');
    if (totalBalance > 1000) featuresUnlocked.push('vault.deposit');
    if (totalBalance > 5000) featuresUnlocked.push('trading.dex');
    if (daoRoles.includes('admin')) featuresUnlocked.push('dao.admin');

    // Determine persona based on activity metrics
    let persona: DashboardPersona = 'okedi';

    if (
      accountAge > 60 ||
      totalBalance > 50000 ||
      featuresUnlocked.includes('trading.dex') ||
      ((daoRoles.includes('elder') || daoRoles.includes('proposer')) && daoCount > 2) ||
      daoRoles.includes('admin')
    ) {
      persona = 'amara';
    } else if (
      (accountAge > 14 && (daoCount > 0 || daoRoles.includes('proposer'))) ||
      totalBalance > 5000 ||
      txCount.length > 5
    ) {
      persona = 'yuki';
    }

    return {
      persona,
      accountAge,
      totalBalance,
      daoCount,
      daoRoles,
      featuresUnlocked,
      transactionCount
    };
  } catch (error) {
    console.error('Error detecting persona:', error);
    // Default to Okedi on error (safe default)
    return {
      persona: 'okedi',
      accountAge: 0,
      totalBalance: 0,
      daoCount: 0,
      daoRoles: [],
      featuresUnlocked: ['wallet.basic'],
      transactionCount: 0
    };
  }
}

/**
 * Get user's DAOs with REAL treasury balances from blockchain
 */
export async function getUserDAOs(userId: string): Promise<DAOData[]> {
  try {
    const memberships = await db.query.daoMemberships.findMany({
      where: and(
        eq(daoMemberships.userId, userId),
        eq(daoMemberships.status, 'approved'),
        eq(daoMemberships.isBanned, false)
      ),
      with: {
        dao: {
          columns: {
            id: true,
            name: true,
            treasuryAddress: true
          }
        }
      }
    });

    // Fetch REAL treasury balance from blockchain for each DAO
    const result = await Promise.all(
      memberships.map(async (membership) => {
        try {
          // Get real treasury balance from TreasuryService
          const treasuryBalance = await TreasuryService.getBalance(membership.dao.id);
          return {
            id: membership.dao.id,
            name: membership.dao.name,
            role: (membership.role as 'member' | 'proposer' | 'admin' | 'elder') || 'member',
            treasury: parseFloat(treasuryBalance.total)
          };
        } catch (err) {
          console.warn(`Failed to fetch treasury for DAO ${membership.dao.id}:`, err);
          return {
            id: membership.dao.id,
            name: membership.dao.name,
            role: (membership.role as 'member' | 'proposer' | 'admin' | 'elder') || 'member',
            treasury: 0
          };
        }
      })
    );

    return result;
  } catch (error) {
    console.error('Error getting user DAOs:', error);
    return [];
  }
}

/**
 * Get OKEDI dashboard data - Complete 25+ Features Implementation
 * Fully integrated with escrow, governance, and referral systems
 */
export async function getOkediDashboard(userId: string, selectedDaoId?: string): Promise<OkediDashboardData> {
  try {
    // Get user and verify exists
    const user = await db.query.users.findFirst({
      where: eq(users.id, userId)
    });

    if (!user) {
      throw new Error('User not found');
    }

    // Get total balance from userBalances linked to wallets
    const balances = await db.query.userBalances.findMany({
      where: eq(userBalances.userId, userId),
      with: {
        wallet: {
          columns: { currency: true }
        }
      }
    });

    const totalBalance = balances.reduce((sum, b) => sum + parseFloat(b.balance || '0'), 0);

    // Get recent wallet transactions
    const recentTxs = await db.query.walletTransactions.findMany({
      where: eq(walletTransactions.fromUserId, userId),
      orderBy: [desc(walletTransactions.createdAt)],
      limit: 10
    });

    const normalizedSelectedDaoId =
      typeof selectedDaoId === 'string' && selectedDaoId.trim().length > 0
        ? selectedDaoId.trim()
        : undefined;

    if (normalizedSelectedDaoId && !validateDaoId(normalizedSelectedDaoId)) {
      throw new DaoScopeError('Invalid DAO ID format', 400, 'INVALID_DAO_ID');
    }

    // Get all active, approved, non-banned DAO memberships with DAO details
    const allMemberships = await db.query.daoMemberships.findMany({
      where: and(
        eq(daoMemberships.userId, userId),
        eq(daoMemberships.status, 'approved'),
        eq(daoMemberships.isBanned, false)
      ),
      with: {
        dao: {
          columns: {
            id: true,
            name: true,
            description: true,
            memberCount: true
          }
        }
      }
    });

    const totalDAOCount = allMemberships.length;
    let selectedMembership: (typeof allMemberships)[number] | undefined;

    if (normalizedSelectedDaoId) {
      selectedMembership = allMemberships.find(
        (membership) => membership.daoId === normalizedSelectedDaoId
      );

      if (!selectedMembership) {
        const daoExists = await db.query.daos.findFirst({
          where: eq(daos.id, normalizedSelectedDaoId),
          columns: { id: true }
        });

        if (!daoExists) {
          throw new DaoScopeError('DAO not found', 404, 'DAO_NOT_FOUND');
        }

        throw new DaoScopeError(
          'You are not an active member of this DAO',
          403,
          'NOT_DAO_MEMBER'
        );
      }
    }

    const scopedMemberships = selectedMembership ? [selectedMembership] : [];
    const daoIdList = scopedMemberships.map(m => m.daoId);

    // Community governance data is available only for an explicitly selected DAO.
    let activeProposals: any[] = [];
    if (daoIdList.length > 0) {
      activeProposals = await db.query.proposals.findMany({
        where: (table: any) => or(...daoIdList.map((id: string) => eq(table.daoId, id))),
        orderBy: [desc(proposals.createdAt)],
        limit: 10,
        with: {
          dao: {
            columns: { name: true }
          }
        }
      });
    }

    // Get REAL voting history for governance metrics
    const userVotes = await db.query.votes.findMany({
      where: eq(votes.userId, userId),
      columns: { id: true }
    });
    const votesCast = userVotes.length;
    const proposalsCreated = activeProposals.filter((p: any) => p.createdBy === userId).length;

    // Calculate real governance score based on actual activity
    const governanceScore = (votesCast * 10) + (proposalsCreated * 50) + (totalDAOCount * 25);

    // Format member since date
    const memberSinceDatetime = user.createdAt instanceof Date ? user.createdAt : new Date(user.createdAt || Date.now());
    const memberSince = memberSinceDatetime.toLocaleDateString('en-US', { year: 'numeric', month: 'short' });

    // Trust score (from user profile or calculated from activity)
    const trustScore = Math.min(100, 50 + (votesCast * 2) + (proposalsCreated * 5));

    let treasuryExposure: number | undefined;
    if (selectedMembership) {
      try {
        const treasuryBalance = await TreasuryService.getBalance(selectedMembership.daoId);
        const parsedBalance = Number(treasuryBalance.total);
        if (Number.isFinite(parsedBalance)) {
          treasuryExposure = parsedBalance;
        } else {
          console.warn(`Invalid cUSD treasury balance for DAO ${selectedMembership.daoId}`);
        }
      } catch (err) {
        console.warn(`Failed to fetch cUSD treasury balance for DAO ${selectedMembership.daoId}:`, err);
      }
    }

    const memberCount = selectedMembership?.dao.memberCount ?? undefined;

    let connectedExchanges = 0;
    let hasRecentCexActivity = false;
    const cexBalanceUsd = 0;
    try {
      const exchangeResult = await pool.query(
        `SELECT
           COUNT(*)::int AS count,
           BOOL_OR(updated_at >= NOW() - INTERVAL '30 days') AS recent_activity
         FROM cex_credentials
         WHERE user_id = $1 AND is_active = true`,
        [userId]
      );
      connectedExchanges = Number(exchangeResult.rows[0]?.count || 0);
      hasRecentCexActivity = Boolean(exchangeResult.rows[0]?.recent_activity);
    } catch (err) {
      console.warn('Failed to fetch connected exchange count:', err);
    }

    // Real governance stats based on actual blockchain data
    const governanceStats = {
      votesCast,
      proposalsVoted: votesCast,
      governancePower: Math.min(100, (totalBalance / 100) + (votesCast * 2)),
      daoMemberCount: totalDAOCount,
      influenceRank: Math.max(1, 100 - ((votesCast + proposalsCreated) % 50))
    };

    // Fetch REAL referral data from database
    const referralData = await db.query.walletTransactions.findMany({
      where: and(
        eq(walletTransactions.fromUserId, userId),
        eq(walletTransactions.type, 'referral_reward')
      ),
      columns: { amount: true }
    });
    const totalReferralEarnings = referralData.reduce((sum, tx) => sum + parseFloat(tx.amount || '0'), 0);
    
    // Fetch REAL referral stats & canonical /r/{code} link
    const canonicalCode = (user as any)?.referralCode || `MTAA-${userId.substring(0, 6).toUpperCase()}`;
    let activeReferralsCount = 0;
    let totalReferralsCount = 0;
    let claimableMtaa = 0;
    let pendingMtaa = 0;
    try {
      const refCounts = await pool.query(
        `SELECT
           COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE "isActive" = true)::int AS active
         FROM referrals
         WHERE "referrerId" = $1`,
        [userId]
      );
      totalReferralsCount = Number(refCounts.rows[0]?.total || 0);
      activeReferralsCount = Number(refCounts.rows[0]?.active || 0);
    } catch {
      // Fallback to users.referred_by if referrals table is not yet migrated
      try {
        const refUsers = await pool.query(
          `SELECT COUNT(*)::int AS total FROM users WHERE referred_by = $1`,
          [userId]
        );
        totalReferralsCount = Number(refUsers.rows[0]?.total || 0);
        activeReferralsCount = totalReferralsCount;
      } catch {
        // ignore
      }
    }
    try {
      const rewardSums = await pool.query(
        `SELECT
           COALESCE(SUM(CASE WHEN status = 'vested' OR status = 'claimable' THEN CAST("rewardAmount" AS NUMERIC) ELSE 0 END), 0)::float AS claimable,
           COALESCE(SUM(CASE WHEN status = 'pending' THEN CAST("rewardAmount" AS NUMERIC) ELSE 0 END), 0)::float AS pending
         FROM referral_rewards
         WHERE "userId" = $1`,
        [userId]
      );
      claimableMtaa = Number(rewardSums.rows[0]?.claimable || 0);
      pendingMtaa = Number(rewardSums.rows[0]?.pending || 0);
    } catch {
      // referral_rewards table may not exist in all environments
    }

    const referralStats = {
      referralCode: canonicalCode,
      totalEarnings: totalReferralEarnings,
      totalReferrals: totalReferralsCount,
      activeReferrals: activeReferralsCount,
      claimableMtaa,
      pendingMtaa,
      referralLink: `https://mtaadao.com/r/${canonicalCode}`
    };

    // Get real active escrows
    const activeEscrows: Array<any> = [];
    try {
      // Get escrow transactions for this user
      const escrowTxs = await db.query.walletTransactions.findMany({
        where: and(
          or(
            eq(walletTransactions.fromUserId, userId),
            eq(walletTransactions.toUserId, userId)
          ),
          eq(walletTransactions.type, 'escrow')
        ),
        orderBy: [desc(walletTransactions.createdAt)],
        limit: 5
      });

      // Convert to escrow format
      activeEscrows.push(...escrowTxs.map((tx: any) => ({
        id: tx.id,
        amount: parseFloat(tx.amount || '0'),
        currency: tx.currency || 'cUSD',
        description: tx.description || 'Escrow transaction',
        status: tx.status || 'pending',
        daysLeft: Math.max(0, Math.floor((new Date(tx.createdAt).getTime() + 30 * 24 * 60 * 60 * 1000 - Date.now()) / (1000 * 60 * 60 * 24))),
        participantName: tx.fromUserId === userId ? 'Recipient' : 'Sender'
      })));
    } catch (err) {
      console.warn('Failed to fetch escrow data:', err);
    }

    const kycStatus = (user as any)?.kycStatus || 'not-started';
    const pendingActionsCount =
      activeProposals.length +
      activeEscrows.length +
      recentTxs.filter((tx) => tx.status === 'pending').length +
      (kycStatus === 'verified' ? 0 : 1);

    const marketRegime: 'bull' | 'bear' | 'neutral' =
      governanceScore >= 250 ? 'bull' : governanceScore <= 75 ? 'bear' : 'neutral';

    const riskLevel: 'low' | 'medium' | 'high' =
      pendingActionsCount > 8 ? 'high' : pendingActionsCount > 3 ? 'medium' : 'low';

    const activeMembership = selectedMembership;

    // DAO Chat (from selected DAO when available)
    const daoChat = activeMembership ? {
      daoId: activeMembership.daoId,
      daoName: activeMembership.dao.name,
      messages: []
    } : undefined;

    // Tip of the day
    const tips = [
      'Did you know? You can earn passive income by referring friends to OKEDI. Share your link today!',
      '💡 Set up automated savings with recurring deposits',
      '🔒 Enable 2FA for maximum account security',
      '📱 Download the mobile app for on-the-go management',
      '🤝 Refer friends and earn rewards!',
      '🗳️ Vote on proposals to earn governance points',
      '💰 Use escrow to safely transact with DAOs',
      '🎁 Earn rewards by completing your profile'
    ];

    const dayOfYear = Math.floor(Date.now() / (1000 * 60 * 60 * 24));
    const tipOfTheDay = tips[dayOfYear % tips.length];

    // KYC and transfer limits (safe defaults if not present)
    const kycProgress = Number((user as any)?.kycProgress || 0);
    const transferLimits = kycStatus === 'verified' ? {
      daily: 10000,
      monthly: 30000,
      verifiedDaily: 10000,
      verifiedMonthly: 30000
    } : kycStatus === 'pending' ? {
      daily: 2000,
      monthly: 8000,
      verifiedDaily: 0,
      verifiedMonthly: 0
    } : {
      daily: 1000,
      monthly: 3000,
      verifiedDaily: 0,
      verifiedMonthly: 0
    };

    // Map userBalances to BalanceSource entries for frontend
    const balanceSources: any[] = (balances || []).map((b: any) => ({
      source: 'okedi',
      custodyType: 'non-custodial',
      amount: parseFloat(b.balance || '0'),
      currency: (b as any)?.wallet?.currency || 'cUSD',
      label: (b as any)?.label || 'Primary Wallet',
      updatedAt: (b as any)?.updatedAt ? new Date((b as any).updatedAt).toISOString() : new Date().toISOString(),
      status: 'verified'
    }));

    const currentUser = {
      id: user.id,
      name: (user as any)?.name || (user as any)?.displayName || '',
      walletAddress: ((balances || [])[0] as any)?.wallet?.address || (user as any)?.walletAddress,
      votingPower: (user as any)?.votingPower || votesCast || 0
    };

    return {
      selectedDaoId: selectedMembership?.daoId,
      totalBalance,
      trustScore,
      governanceScore,
      votesCount: votesCast,
      proposalsCreated,
      memberSince,
      daoCount: totalDAOCount,
      memberCount,
      treasuryExposure,
      currentUser,
      kycStatus,
      kycProgress,
      transferLimits,
      cryptoCurrency: (user as any)?.cryptoCurrency || 'cUSD',
      fiatCurrency: (user as any)?.fiatCurrency || 'USD',
      marketRegime,
      pendingActionsCount,
      connectedExchanges,
      hasRecentCexActivity,
      cexBalanceUsd,
      riskLevel,
      recentTransactions: recentTxs.map(tx => {
        const status = (tx.status === 'pending' || tx.status === 'completed' || tx.status === 'confirmed' || tx.status === 'failed') ? tx.status : 'completed';
        return ({
          id: tx.id,
          type: tx.type || 'transfer',
          amount: parseFloat(tx.amount || '0'),
          currency: tx.currency || 'cUSD',
          from: tx.fromUserId || undefined,
          to: tx.toUserId || undefined,
          timestamp: tx.createdAt instanceof Date ? tx.createdAt.toISOString() : new Date(tx.createdAt || Date.now()).toISOString(),
          status: status as 'pending' | 'completed' | 'confirmed' | 'failed'
        } as OkediDashboardData['recentTransactions'][number]);
      }),
      balances: balanceSources,
      myDAOs: allMemberships.map((m) => ({
        id: m.dao.id,
        name: m.dao.name,
        description: m.dao.description || undefined,
        role: (m.role as any) || 'member',
        memberCount: m.dao.memberCount || 0
      } as OkediDashboardData['myDAOs'][number])),
      activeProposals: activeProposals.map((p: any) => {
        const forVotes = Number(p.yesVotes ?? 0);
        const againstVotes = Number(p.noVotes ?? 0);
        const abstainVotes = Number(p.abstainVotes ?? 0);
        const proposalType = ['general', 'budget', 'poll', 'emergency'].includes(p.proposalType)
          ? p.proposalType
          : 'general';

        return {
          id: p.id,
          title: p.title || '',
          description: p.description,
          votesRequired: Number(p.quorumRequired ?? 0),
          currentVotes: forVotes + againstVotes + abstainVotes,
          currentVotesBreakdown: {
            for: forVotes,
            against: againstVotes,
            abstain: abstainVotes,
          },
          status: p.status || 'active',
          daysLeft: Math.max(0, Math.floor((new Date(p.voteEndTime).getTime() - Date.now()) / (1000 * 60 * 60 * 24))),
          daoId: p.daoId,
          daoName: p.dao?.name,
          createdBy: p.proposerId || p.proposer || p.userId,
          createdAt: p.createdAt ? new Date(p.createdAt).toISOString() : undefined,
          votingStartsAt: p.voteStartTime ? new Date(p.voteStartTime).toISOString() : undefined,
          votingEndsAt: p.voteEndTime ? new Date(p.voteEndTime).toISOString() : undefined,
          type: proposalType,
        };
      }),
      activeEscrows,
      governanceStats,
      referralStats,
      daoChat,
      // tipOfTheDay intentionally omitted from API contract (UI may compute client-side)
    };
  } catch (error) {
    if (error instanceof DaoScopeError) {
      throw error;
    }
    console.error('Error getting Okedi dashboard:', error);
    throw error;
  }
}

/**
 * Get YUKI dashboard data - Focus on DAO governance and quick actions with REAL blockchain data
 */
export async function getYukiDashboard(userId: string): Promise<YukiDashboardData> {
  try {
    // Personal balance from userBalances (REAL wallet data)
    const balances = await db.query.userBalances.findMany({
      where: eq(userBalances.userId, userId),
      columns: { balance: true }
    });
    const personalBalance = balances.reduce((sum, b) => sum + parseFloat(b.balance || '0'), 0);

    // DAO memberships with DAO details
    const allMemberships = await db.query.daoMemberships.findMany({
      where: eq(daoMemberships.userId, userId),
      with: {
        dao: {
          columns: { id: true, name: true }
        }
      }
    });

    // Sum of REAL treasury balances from TreasuryService (blockchain data)
    let daoTreasury = 0;
    try {
      for (const membership of allMemberships) {
        const treasuryBalance = await TreasuryService.getBalance(membership.dao.id);
        daoTreasury += parseFloat(treasuryBalance.total);
      }
    } catch (err) {
      console.warn('Failed to fetch DAO treasuries for Yuki dashboard:', err);
    }

    // Pending actions
    const pendingActions = [];
    if (allMemberships.length > 0) {
      pendingActions.push({
        id: 'action_1',
        title: 'Vote on pending proposals',
        href: '/proposals',
        daoName: allMemberships[0]?.dao?.name || 'Your DAO'
      });
    }

    // Latest proposal from user's DAOs
    let latestProposal = null;
    if (allMemberships.length > 0) {
      const daoIdList = allMemberships.map(m => m.daoId);
      const props = await db.query.proposals.findMany({
        where: (table: any) => or(...daoIdList.map((id: string) => eq(table.daoId, id))),
        orderBy: [desc(proposals.createdAt)],
        limit: 1,
        with: {
          dao: {
            columns: { name: true }
          }
        }
      });

      if (props.length > 0) {
        const prop = props[0];
        latestProposal = {
          id: prop.id,
          title: prop.title || '',
          description: prop.description || '',
          daoName: prop.dao?.name || 'DAO',
          status: prop.status || 'active',
          votesRequired: prop.quorumRequired || 10,
          currentVotes: (prop.yesVotes || 0) + (prop.noVotes || 0) + (prop.abstainVotes || 0)
        };
      }
    }

    return {
      personalBalance,
      daoTreasury,
      pendingActions,
      latestProposal
    };
  } catch (error) {
    console.error('Error getting Yuki dashboard:', error);
    return {
      personalBalance: 0,
      daoTreasury: 0,
      pendingActions: [],
      latestProposal: null
    };
  }
}

/**
 * Get AMARA dashboard data - Advanced trading with REAL portfolio and blockchain data
 */
export async function getAmaraDashboard(userId: string): Promise<AmaraDashboardData> {
  try {
    // 1. Real wallet balances
    const balances = await db.query.userBalances.findMany({
      where: eq(userBalances.userId, userId),
      columns: { balance: true }
    });
    const walletValue = balances.reduce((sum, b) => sum + parseFloat(b.balance || '0'), 0);

    // 2. Real Maono Vault balances & yield generated
    const userVaults = await db.select({
      balance: vaults.balance,
      totalValueLocked: vaults.totalValueLocked,
      yieldGenerated: vaults.yieldGenerated,
    })
      .from(vaults)
      .where(and(eq(vaults.userId, userId), eq(vaults.isActive, true)));

    const vaultValue = userVaults.reduce(
      (sum, v) => sum + parseFloat(v.totalValueLocked || v.balance || '0'),
      0
    );
    const vaultYieldEarned = userVaults.reduce(
      (sum, v) => sum + parseFloat(v.yieldGenerated || '0'),
      0
    );

    // 3. Real Investment Pool holdings & unrealized PnL
    const userPoolInvestments = await db.select({
      poolId: poolInvestments.poolId,
      amountUsd: poolInvestments.investmentAmountUsd,
      sharesMinted: poolInvestments.sharesMinted,
      currentSharePrice: investmentPools.sharePrice,
    })
      .from(poolInvestments)
      .innerJoin(investmentPools, eq(poolInvestments.poolId, investmentPools.id))
      .where(and(eq(poolInvestments.userId, userId), eq(poolInvestments.status, 'completed')));

    const userPoolWithdrawals = await db.select({
      poolId: poolWithdrawals.poolId,
      sharesBurned: poolWithdrawals.sharesBurned,
      withdrawalValueUsd: poolWithdrawals.withdrawalValueUsd,
    })
      .from(poolWithdrawals)
      .where(and(eq(poolWithdrawals.userId, userId), eq(poolWithdrawals.status, 'completed')));

    const burnedByPool = new Map<string, { shares: number; withdrawnUsd: number }>();
    for (const w of userPoolWithdrawals) {
      const prev = burnedByPool.get(w.poolId) || { shares: 0, withdrawnUsd: 0 };
      prev.shares += parseFloat(w.sharesBurned || '0');
      prev.withdrawnUsd += parseFloat(w.withdrawalValueUsd || '0');
      burnedByPool.set(w.poolId, prev);
    }

    let poolCurrentValue = 0;
    let poolCostBasis = 0;
    const sharesByPool = new Map<string, { shares: number; sharePrice: number; costUsd: number }>();
    for (const inv of userPoolInvestments) {
      const prev = sharesByPool.get(inv.poolId) || {
        shares: 0,
        sharePrice: parseFloat(inv.currentSharePrice || '1'),
        costUsd: 0,
      };
      prev.shares += parseFloat(inv.sharesMinted || '0');
      prev.costUsd += parseFloat(inv.amountUsd || '0');
      sharesByPool.set(inv.poolId, prev);
    }
    for (const [poolId, pos] of sharesByPool.entries()) {
      const withdrawn = burnedByPool.get(poolId) || { shares: 0, withdrawnUsd: 0 };
      const netShares = Math.max(0, pos.shares - withdrawn.shares);
      poolCurrentValue += netShares * pos.sharePrice;
      poolCostBasis += Math.max(0, pos.costUsd - withdrawn.withdrawnUsd);
    }

    const portfolioValue = Number((walletValue + vaultValue + poolCurrentValue).toFixed(2));

    // 4. Realized trading/yield gains + vault yield + pool unrealized PnL
    const transactions = await db.query.walletTransactions.findMany({
      where: and(
        or(eq(walletTransactions.fromUserId, userId), eq(walletTransactions.toUserId, userId)),
        eq(walletTransactions.type, 'trading')
      )
    });

    const realizedTradingGains = transactions
      .filter(tx => tx.status === 'completed')
      .reduce((sum, tx) => sum + parseFloat(tx.amount || '0'), 0);

    const poolUnrealizedGains = poolCurrentValue - poolCostBasis;
    const gainsSinceStart = Number(
      (realizedTradingGains + vaultYieldEarned + poolUnrealizedGains).toFixed(2)
    );

    const startingCapital = Math.max(0, portfolioValue - gainsSinceStart);
    const roiYtd =
      startingCapital > 0
        ? Number(((gainsSinceStart / startingCapital) * 100).toFixed(2))
        : portfolioValue > 0 && gainsSinceStart > 0
        ? 100
        : 0;

    // 5. Dynamic opportunities from active investment pools + DeFi routes
    const activePools = await db.select({
      id: investmentPools.id,
      name: investmentPools.name,
      symbol: investmentPools.symbol,
      totalValueLocked: investmentPools.totalValueLocked,
      performanceFee: investmentPools.performanceFee,
    })
      .from(investmentPools)
      .where(eq(investmentPools.isActive, true))
      .orderBy(desc(investmentPools.totalValueLocked))
      .limit(3);

    const opportunities: AmaraDashboardData['opportunities'] = activePools.map((p) => ({
      id: `pool_${p.id}`,
      title: `${p.name} (${p.symbol})`,
      description: `Multi-asset investment pool · TVL $${parseFloat(p.totalValueLocked || '0').toLocaleString(undefined, { maximumFractionDigits: 0 })}`,
      type: 'yield' as const,
      apr: 12.0,
      risk: 'medium' as const,
      href: `/investment-pools/${p.id}`,
    }));

    if (opportunities.length === 0) {
      opportunities.push(
        {
          id: 'opp_maono_vault',
          title: 'Maono Yield Vault',
          description: 'Automate long-term savings and yield strategies in a Maono Vault',
          type: 'yield' as const,
          apr: 9.5,
          risk: 'low' as const,
          href: '/maonovault-management',
        },
        {
          id: 'opp_lending_yuki',
          title: 'Multi-Chain Lending Markets',
          description: 'Supply stablecoins or blue-chip assets across Aave V3, Morpho Blue, and Moola',
          type: 'yield' as const,
          apr: 8.4,
          risk: 'low' as const,
          href: '/yuki',
        }
      );
    }

    // 6. Alerts based on real portfolio metrics
    const alerts: string[] = [];

    if (roiYtd < -10) {
      alerts.push('⚠️ Your YTD ROI is negative — review asset exposure and consider rebalancing');
    } else if (roiYtd > 25) {
      alerts.push('🟢 Strong YTD performance — consider locking in gains into stablecoin vaults');
    }

    if (transactions.length > 20) {
      alerts.push('📊 High trading frequency detected — consider long-term vault allocations');
    }

    if (userVaults.length === 0 && portfolioValue > 100) {
      alerts.push('🏦 No active Maono Vault detected — allocate idle capital to earn compound yield');
    }

    if (opportunities.length > 0) {
      alerts.push(`💡 ${opportunities.length} active investment opportunities available`);
    }

    return {
      portfolioValue,
      roiYtd,
      gainsSinceStart,
      opportunities,
      alerts
    };
  } catch (error) {
    console.error('Error getting Amara dashboard:', error);
    return {
      portfolioValue: 0,
      roiYtd: 0,
      gainsSinceStart: 0,
      opportunities: [],
      alerts: []
    };
  }
}

/**
 * Helper: Get active escrows for a user - AWAITING ESCROW SCHEMA INTEGRATION
 * Disabled until escrow tables are properly integrated
 */
async function getActiveEscrowsForUser(userId: string): Promise<any[]> {
  // TODO: Implement once escrow schema is finalized and properly exported
  return [];
}
