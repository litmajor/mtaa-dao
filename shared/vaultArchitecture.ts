/**
 * Canonical Unified Vault Domain Model & Architecture Classification
 *
 * Central idea: A vault is a single-asset, single-network financial container
 * configured across 5 independent dimensions:
 *   1. Purpose             (savings | locked_savings | yield | community_treasury)
 *   2. Asset & Network     (single asset + chainId)
 *   3. Contribution Policy (unrestricted | one_time | weekly | monthly | quarterly | custom)
 *   4. Withdrawal Policy   (flexible | vault_maturity | deposit_maturity | governance)
 *   5. Allocation Strategy (idle | lending | liquidity_pool | staking)
 *
 * Products (Savings Vault, Locked Savings Vault, Yield Vault, Community Vault)
 * are configurations of this unified model, and a Savings/Locked Savings vault
 * can explicitly opt into a yield strategy later via user-authorized change.
 */

export type VaultPurpose =
  | 'savings'
  | 'locked_savings'
  | 'yield'
  | 'community_treasury';

export type ContributionCadence =
  | 'unrestricted'
  | 'one_time'
  | 'weekly'
  | 'monthly'
  | 'quarterly'
  | 'custom';

export type WithdrawalPolicyType =
  | 'flexible'
  | 'vault_maturity'
  | 'deposit_maturity'
  | 'governance';

export type AllocationStrategyType =
  | 'idle'
  | 'lending'
  | 'liquidity_pool'
  | 'staking';

export type VaultLifecycleStatus =
  | 'configured'
  | 'deployment_pending'
  | 'deployed'
  | 'active'
  | 'paused'
  | 'matured'
  | 'impaired'
  | 'closed';

export type VaultCustodyCategory =
  | 'onchain_vault'
  | 'personal_container'
  | 'community_treasury';

export interface UnifiedVaultConfig {
  purpose: VaultPurpose;
  asset: string;
  chainId: number;
  contributionPolicy: {
    cadence: ContributionCadence;
    targetAmount?: string;
    automationMode: 'manual' | 'authorized_relayer' | 'prefunded';
  };
  withdrawalPolicy: {
    type: WithdrawalPolicyType;
    maturityDate?: string | null;
    depositLockDays?: number | null;
    earlyExitAllowed: boolean;
    earlyExitPenaltyBps?: number;
  };
  allocationStrategy: {
    type: AllocationStrategyType;
    strategyId?: string | null;
    allowStrategyUpgrade: boolean;
    liquidityWarning?: string;
  };
}

export interface VaultFinancialRecord {
  owner: string;
  asset: string;
  chainId: number;
  principalDeposited: string;
  currentNav: string;
  yieldEarned: string;
  strategy: AllocationStrategyType;
  contributionCadence: ContributionCadence;
  lockPolicy: WithdrawalPolicyType;
  maturityDate: string | null;
  withdrawableAmount: string;
  status: VaultLifecycleStatus;
  custody: {
    category: VaultCustodyCategory;
    contractAddress: string | null;
    ownershipModel: 'single_owner' | 'dao_multisig' | 'wallet_linked';
  };
}

export interface VaultArchitectureMeta {
  category: VaultCustodyCategory;
  badgeLabel: string;
  disclosure: string;
  requiresContract: boolean;
}

/**
 * Validate whether an allocation strategy change (e.g. Savings -> Yield)
 * is compatible with the vault's custody & withdrawal policy.
 */
export function validateStrategyTransition(params: {
  purpose: VaultPurpose;
  currentStrategy: AllocationStrategyType;
  nextStrategy: AllocationStrategyType;
  userAuthorized: boolean;
  hasDeployedContract: boolean;
}): { allowed: boolean; reason?: string; liquidityNotice?: string } {
  if (!params.userAuthorized) {
    return { allowed: false, reason: 'Explicit user authorization is required to change vault strategy.' };
  }
  if (params.currentStrategy === params.nextStrategy) {
    return { allowed: true };
  }
  if (params.nextStrategy !== 'idle' && !params.hasDeployedContract) {
    return {
      allowed: false,
      reason: 'An on-chain vault contract must be deployed before enabling a yield strategy.',
    };
  }
  return {
    allowed: true,
    liquidityNotice:
      params.nextStrategy === 'idle'
        ? 'Returning to idle holds assets directly in the vault with no external protocol risk.'
        : 'Enabling yield deploys assets into an external strategy; redemptions depend on strategy liquidity and settlement.',
  };
}

export function getVaultArchitectureMeta(
  vaultType?: string | null,
  contractAddress?: string | null,
): VaultArchitectureMeta {
  const normalized = (vaultType || 'regular').toLowerCase();
  const hasAddress = Boolean(contractAddress && /^0x[a-fA-F0-9]{40}$/.test(contractAddress));

  if (normalized === 'dao_treasury' || normalized === 'community_treasury') {
    return {
      category: 'community_treasury',
      badgeLabel: 'Canonical DAO Treasury',
      disclosure: hasAddress
        ? 'Linked to your DAO multisig treasury contract. Governance proposals and approvals control disbursements.'
        : 'Linked to your DAO treasury record. Deploy or bind a ChamaTreasury multisig to enable on-chain custody.',
      requiresContract: false,
    };
  }

  if (normalized === 'yield' || normalized === 'maono') {
    return {
      category: 'onchain_vault',
      badgeLabel: hasAddress ? 'On-Chain Smart Contract' : 'On-Chain Vault (Pending Deploy)',
      disclosure: hasAddress
        ? 'Controlled by a deployed MaonoVault smart contract with verifiable on-chain shares and balances.'
        : 'Tracking configuration only until deployed via MaonoVaultFactory on-chain.',
      requiresContract: true,
    };
  }

  if (normalized === 'locked_savings') {
    return {
      category: 'personal_container',
      badgeLabel: hasAddress ? 'On-Chain Locked Vault' : 'Goal Container (Self-Custody)',
      disclosure: hasAddress
        ? 'Time-locked savings rules enforced by the deployed vault contract.'
        : 'Savings goal and target unlock date tracked in your profile. Assets remain in your own wallet — not locked by a platform smart contract.',
      requiresContract: false,
    };
  }

  return {
    category: 'personal_container',
    badgeLabel: hasAddress ? 'On-Chain Savings Vault' : 'Personal Container (Self-Custody)',
    disclosure: hasAddress
      ? 'On-chain savings vault holding your selected single asset under your ownership.'
      : 'Wallet-linked portfolio and savings tracking container. MtaaDAO never holds or freezes your funds.',
    requiresContract: false,
  };
}
