/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * Multisig Treasury API Client (Unified End-to-End)
 * ═══════════════════════════════════════════════════════════════════════════════
 * 
 * Complete client API for multisig workflows:
 * - Register an existing deployed treasury (admin only)
 * - Propose withdrawals (admin only)
 * - List pending approvals (all members)
 * - Sign approvals (signers only)
 * - Execute approvals (signers only)
 * 
 * Integrated with: `/v1/daos/:daoId/treasury/multisig/*` backend
 */

import { authClient } from '@/utils/authClient';

const CHAMA_TREASURY_ABI = [
  'function isSigner(address account) view returns (bool)',
  'function proposeWithdrawal(address recipient, uint256 amount, uint256 amountKES, string reason, uint8 proposalType, uint256 strategyId) returns (uint256 proposalId)',
  'function proposeAdmin(uint8 action, address target, address target2, uint256 a, uint256 b, uint256 c, string text) returns (uint256 proposalId)',
  'function confirmProposal(uint256 proposalId)',
  'function executeProposal(uint256 proposalId)',
  'function cancelProposal(uint256 proposalId)',
] as const;

// ────────────────────────────────────────────────────────────────────────────────
// TYPE DEFINITIONS
// ────────────────────────────────────────────────────────────────────────────────

export interface MultisigCreateRequest {
  signers: string[];
  requiredSignatures: number;
  chainId?: number;
  simulation?: false;
}

export interface MultisigCreateResponse {
  success: boolean;
  multisigId: string;
  multisigAddress: string;
  signers: string[];
  requiredSignatures: number;
  chainId: number;
  createdAt: string;
  createdBy: string;
  status: 'deployed';
}

export interface ChamaTimelockPreset {
  preset: string;
  label: string;
  smallTransferLimitCusd: number;
  smallTransferPctOfTarget: number;
  smallTransferDelaySeconds: number;
  largeTransferDelaySeconds: number;
  rationale: string;
}

export interface TimelocksUpdateInput {
  preset?: string;
  smallTransferMode?: 'preset' | 'explicit_cusd' | 'explicit_kes' | 'percent_of_target';
  smallTransferLimitCusd?: number | string;
  smallTransferLimitKes?: number | string;
  smallTransferPctOfTarget?: number | string;
  targetAmountCusd?: number | string;
  targetAmountKes?: number | string;
  currentPotCusd?: number | string;
  minLimitCusd?: number | string;
  maxLimitCusd?: number | string;
  smallTransferDelaySeconds?: number | string;
  smallTransferDelayHours?: number | string;
  largeTransferDelaySeconds?: number | string;
  largeTransferDelayHours?: number | string;
  reason?: string;
}

export interface MultisigConfig {
  configured: boolean;
  multisigEnabled: boolean;
  chamaTreasuryAddress: string | null;
  daoType?: string | null;
  mode: 'LEDGER_ONLY' | 'LIVE_VAULT' | null;
  stablecoin: string | null;
  chainId: number | null;
  requiredApprovals: number;
  totalSigners: number;
  smallTransferLimitWei?: string | null;
  smallTransferLimitCusd?: number | null;
  smallTransferDelaySeconds?: number | null;
  largeTransferDelaySeconds?: number | null;
  timelockPresets?: Record<string, ChamaTimelockPreset>;
}

export interface MultisigConfigResponse {
  success: boolean;
  daoId: string;
  userRole: string;
  config: MultisigConfig;
}

export interface MultisigProposeRequest {
  recipient: string;
  amount: string;
  purpose: string;
  proposerAddress?: string;
}

export interface MultisigApproval {
  id: string;
  daoId: string;
  proposedBy: string;
  recipient: string;
  amount: string;
  purpose: string;
  requiredSignatures: number;
  currentSignatures: number;
  status: 'pending' | 'submitted' | 'approved' | 'executed' | 'rejected' | 'expired';
  approvalCount?: number;
  remainingApprovals?: number;
  approvers?: string[];
  timeUntilExpiry?: number;
  expiresAt: string;
  createdAt: string;
  contractAddress?: string;
  chainId?: number;
  onChainProposalId?: string | null;
  metadata?: Record<string, unknown> | null;
  signers?: Array<{
    address: string;
    userId?: string;
    signed?: boolean;
    signedAt?: string;
  }>;
}

export interface MultisigApprovalsListResponse {
  success: boolean;
  daoId: string;
  approvals: MultisigApproval[];
  pagination: {
    limit: number;
    offset: number;
    total: number;
  };
}

export interface MultisigSignResponse {
  success: boolean;
  approvalId: string;
  status: 'submitted' | 'approved';
  requiredSignatures: number;
  currentSignatures: number;
  transactionHash: string;
  message?: string;
}

export interface MultisigExecuteResponse {
  success: boolean;
  approvalId: string;
  status: 'executed';
  transactionHash?: string;
  newBalance?: string;
  stablecoin?: string;
  netAmount?: string;
  executedAt: string;
}

export interface MultisigSigner {
  id: string;
  address: string;
  role: 'admin' | 'elder' | 'member' | 'signer' | 'lead_signer';
  name?: string;
  activeSince?: string;
  approvalsCount?: number;
  isCurrentUserSigner?: boolean;
}

export interface MultisigSignersResponse {
  success: boolean;
  daoId: string;
  signers: MultisigSigner[];
}

// ────────────────────────────────────────────────────────────────────────────────
// API CLIENT
// ────────────────────────────────────────────────────────────────────────────────

export class MultisigTreasuryAPI {
  private baseUrl = '/api/v1/daos';

  private getHeaders() {
    const authHeaders = authClient.getAuthHeaders();
    return {
      'Content-Type': 'application/json',
      ...authHeaders,
    };
  }

  private async getTreasurySigner(chainId: number, treasuryAddress: string) {
    const [{ getBrowserSignerClient }, { parseAbi }] = await Promise.all([
      import('@/utils/viemBrowser'),
      import('viem'),
    ]);
    const {
      publicClient,
      walletClient,
      accountAddress: signerAddress,
    } = await getBrowserSignerClient(chainId);
    const abi = parseAbi(CHAMA_TREASURY_ABI);
    const contractAddress = treasuryAddress as `0x${string}`;
    const isAuthorized = await publicClient.readContract({
      address: contractAddress,
      abi,
      functionName: 'isSigner',
      args: [signerAddress],
    });
    if (!isAuthorized) {
      throw new Error('Connected wallet is not an authorized on-chain treasury signer');
    }
    return { signerAddress, publicClient, walletClient, contractAddress, abi };
  }

  /**
   * Verify and register the DAO's existing deployed treasury.
   * 
   * REQUIRES: Admin or elder role in DAO
   * SECURITY: Logs CRITICAL audit event
   * 
   * @param daoId - DAO identifier
   * @param request - Multisig creation parameters
   * @returns MultisigCreateResponse
   */
  async createMultisig(
    daoId: string,
    request: MultisigCreateRequest
  ): Promise<MultisigCreateResponse> {
    try {
      const response = await fetch(
        `${this.baseUrl}/${daoId}/treasury/multisig/create`,
        {
          method: 'POST',
          headers: this.getHeaders(),
          body: JSON.stringify(request),
        }
      );

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error?.error || 'Failed to register treasury');
      }

      const data = await response.json();
      return data;
    } catch (error: any) {
      console.error('Treasury registration error:', error);
      throw error;
    }
  }

  /**
   * Fetch multisig configuration for the DAO.
   * 
   * Accessible by: All DAO members
   * 
   * @param daoId - DAO identifier
   * @returns MultisigConfigResponse
   */
  async getConfig(daoId: string): Promise<MultisigConfigResponse> {
    try {
      const response = await fetch(
        `${this.baseUrl}/${daoId}/treasury/multisig/config`,
        {
          method: 'GET',
          headers: this.getHeaders(),
        }
      );

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error?.error || 'Failed to fetch config');
      }

      return await response.json();
    } catch (error: any) {
      console.error('Config fetch error:', error);
      throw error;
    }
  }

  /**
   * Propose a treasury withdrawal / transfer.
   * 
   * REQUIRES: Admin or elder role in DAO
   * SECURITY: Logs HIGH audit event
   * 
   * @param daoId - DAO identifier
   * @param request - Proposal parameters
   * @returns MultisigApproval (newly created)
   */
  async proposeTransfer(
    daoId: string,
    request: MultisigProposeRequest
  ): Promise<MultisigApproval> {
    try {
      const { config } = await this.getConfig(daoId);
      if (!config.configured || !config.chamaTreasuryAddress || !config.chainId) {
        throw new Error('Deploy and register the DAO treasury contract before proposing a withdrawal');
      }
      if (config.mode !== 'LIVE_VAULT') {
        throw new Error('Activate the treasury in LIVE_VAULT mode before proposing a withdrawal');
      }
      const { signerAddress, publicClient, walletClient, contractAddress, abi } =
        await this.getTreasurySigner(config.chainId, config.chamaTreasuryAddress);
      const { parseUnits } = await import('viem');
      const amount = parseUnits(request.amount, 18);

      const response = await fetch(
        `${this.baseUrl}/${daoId}/treasury/multisig/propose`,
        {
          method: 'POST',
          headers: this.getHeaders(),
          body: JSON.stringify({ ...request, proposerAddress: signerAddress }),
        }
      );

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error?.error || 'Failed to propose transfer');
      }

      const payload = await response.json();
      const draft = payload.transaction as MultisigApproval;
      if (!draft?.id) {
        throw new Error('Treasury proposal draft was not created');
      }
      const expectedProposer = draft.metadata?.proposerAddress;
      if (
        typeof expectedProposer !== 'string' ||
        expectedProposer.toLowerCase() !== signerAddress.toLowerCase()
      ) {
        throw new Error('Connected wallet does not match the proposal signer linked to your account');
      }

      const hash = await walletClient.writeContract({
        account: signerAddress,
        chain: null,
        address: contractAddress,
        abi,
        functionName: 'proposeWithdrawal',
        args: [
          request.recipient as `0x${string}`,
          amount,
          0n,
          request.purpose,
          0,
          0n,
        ],
      });
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      if (!receipt || receipt.status !== 'success') {
        throw new Error('Treasury proposal transaction was not confirmed');
      }

      const linked = await fetch(
        `${this.baseUrl}/${daoId}/treasury/multisig/${draft.id}/proposal-submitted`,
        {
          method: 'POST',
          headers: this.getHeaders(),
          body: JSON.stringify({ transactionHash: hash }),
        }
      );
      const linkedPayload = await linked.json();
      if (!linked.ok) {
        throw new Error(
          `${linkedPayload?.error || 'Failed to link the proposal'}; on-chain transaction ${hash} may already exist`
        );
      }
      return { ...draft, status: 'submitted', onChainProposalId: linkedPayload.onChainProposalId };
    } catch (error: any) {
      console.error('Propose transfer error:', error);
      throw error;
    }
  }

  /**
   * List pending multisig approvals.
   * 
   * Accessible by: All DAO members
   * 
   * @param daoId - DAO identifier
   * @param status - Filter by status (optional)
   * @param limit - Pagination limit (default 50)
   * @param offset - Pagination offset (default 0)
   * @returns MultisigApprovalsListResponse
   */
  async getApprovals(
    daoId: string,
    status?: string,
    limit: number = 50,
    offset: number = 0
  ): Promise<MultisigApprovalsListResponse> {
    try {
      const query = new URLSearchParams();
      if (status) query.append('status', status);
      query.append('limit', String(limit));
      query.append('offset', String(offset));

      const response = await fetch(
        `${this.baseUrl}/${daoId}/treasury/multisig/approvals?${query}`,
        {
          method: 'GET',
          headers: this.getHeaders(),
        }
      );

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error?.error || 'Failed to fetch approvals');
      }

      return await response.json();
    } catch (error: any) {
      console.error('Approvals fetch error:', error);
      throw error;
    }
  }

  async getApprovalDetails(daoId: string, approvalId: string): Promise<MultisigApproval> {
    const response = await fetch(
      `${this.baseUrl}/${daoId}/treasury/multisig/${approvalId}`,
      { method: 'GET', headers: this.getHeaders() }
    );
    const payload = await response.json();
    if (!response.ok) {
      throw new Error(payload?.error || 'Failed to fetch approval details');
    }
    return payload.data as MultisigApproval;
  }

  /**
   * Sign (approve) a multisig proposal.
   * 
   * REQUIRES: Be an authorized signer (admin/elder)
   * SECURITY: Logs HIGH audit event
   * 
   * @param daoId - DAO identifier
   * @param approvalId - Approval ID to sign
   * @param comment - Optional comment
   * @returns MultisigSignResponse
   */
  async signApproval(
    daoId: string,
    approvalId: string,
    comment?: string
  ): Promise<MultisigSignResponse> {
    try {
      const approval = await this.getApprovalDetails(daoId, approvalId);
      if (!approval.contractAddress || !approval.onChainProposalId || !approval.chainId) {
        throw new Error('This approval has not been submitted to the DAO treasury contract');
      }
      const { signerAddress, publicClient, walletClient, contractAddress, abi } =
        await this.getTreasurySigner(approval.chainId, approval.contractAddress);
      const proposerAddress = approval.metadata?.proposedByAddress;
      if (
        typeof proposerAddress === 'string' &&
        proposerAddress.toLowerCase() === signerAddress.toLowerCase()
      ) {
        throw new Error('The proposal submitter cannot provide an independent approval');
      }
      if (approval.signers?.some((signer) =>
        signer.address.toLowerCase() === signerAddress.toLowerCase()
      )) {
        throw new Error('Connected wallet has already confirmed this proposal');
      }
      const hash = await walletClient.writeContract({
        account: signerAddress,
        chain: null,
        address: contractAddress,
        abi,
        functionName: 'confirmProposal',
        args: [BigInt(approval.onChainProposalId)],
      });
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      if (!receipt || receipt.status !== 'success') {
        throw new Error('Treasury confirmation transaction was not confirmed');
      }

      const response = await fetch(
        `${this.baseUrl}/${daoId}/treasury/multisig/${approvalId}/sign`,
        {
          method: 'POST',
          headers: this.getHeaders(),
          body: JSON.stringify({ transactionHash: hash, comment }),
        }
      );

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error?.error || 'Failed to sign approval');
      }

      return await response.json();
    } catch (error: any) {
      console.error('Sign approval error:', error);
      throw error;
    }
  }

  async cancelApproval(
    daoId: string,
    approvalId: string,
    reason?: string
  ): Promise<{ success: boolean; approvalId: string; status: 'rejected'; transactionHash: string }> {
    const approval = await this.getApprovalDetails(daoId, approvalId);
    if (!approval.contractAddress || !approval.onChainProposalId || !approval.chainId) {
      throw new Error('This approval has not been submitted to the DAO treasury contract');
    }
    if (!['submitted', 'approved'].includes(approval.status)) {
      throw new Error(`This approval is ${approval.status} and cannot be cancelled`);
    }

    const { signerAddress, publicClient, walletClient, contractAddress, abi } =
      await this.getTreasurySigner(approval.chainId, approval.contractAddress);
    const proposerAddress = approval.metadata?.proposedByAddress;
    if (
      approval.status === 'approved' &&
      (typeof proposerAddress !== 'string' ||
        proposerAddress.toLowerCase() !== signerAddress.toLowerCase())
    ) {
      throw new Error('Only the original proposer can cancel an approved proposal');
    }

    const hash = await walletClient.writeContract({
      account: signerAddress,
      chain: null,
      address: contractAddress,
      abi,
      functionName: 'cancelProposal',
      args: [BigInt(approval.onChainProposalId)],
    });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (!receipt || receipt.status !== 'success') {
      throw new Error('Treasury cancellation transaction was not confirmed');
    }

    const response = await fetch(
      `${this.baseUrl}/${daoId}/treasury/multisig/${approvalId}/reject`,
      {
        method: 'POST',
        headers: this.getHeaders(),
        body: JSON.stringify({ transactionHash: hash, reason }),
      }
    );
    const payload = await response.json();
    if (!response.ok) {
      throw new Error(
        `${payload?.error || 'Failed to record cancellation'}; on-chain transaction ${hash} may already exist`
      );
    }
    return payload;
  }

  /**
   * Execute an approved multisig proposal.
   * 
   * REQUIRES: 
   *   - Be an authorized signer
   *   - Threshold signatures collected
   *   - Timelock expired (if applicable)
   * SECURITY: Logs CRITICAL audit event
   * 
   * @param daoId - DAO identifier
   * @param approvalId - Approval ID to execute
   * @returns MultisigExecuteResponse
   */
  async executeApproval(daoId: string, approvalId: string): Promise<MultisigExecuteResponse> {
    try {
      const approval = await this.getApprovalDetails(daoId, approvalId);
      if (!approval.contractAddress || !approval.onChainProposalId || !approval.chainId) {
        throw new Error('This approval has not been submitted to the DAO treasury contract');
      }
      const { signerAddress, publicClient, walletClient, contractAddress, abi } =
        await this.getTreasurySigner(approval.chainId, approval.contractAddress);
      const hash = await walletClient.writeContract({
        account: signerAddress,
        chain: null,
        address: contractAddress,
        abi,
        functionName: 'executeProposal',
        args: [BigInt(approval.onChainProposalId)],
      });
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      if (!receipt || receipt.status !== 'success') {
        throw new Error('Treasury execution transaction was not confirmed');
      }

      const response = await fetch(
        `${this.baseUrl}/${daoId}/treasury/multisig/${approvalId}/execute`,
        {
          method: 'POST',
          headers: this.getHeaders(),
          body: JSON.stringify({ transactionHash: hash }),
        }
      );

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error?.error || 'Failed to execute approval');
      }

      return await response.json();
    } catch (error: any) {
      console.error('Execute approval error:', error);
      throw error;
    }
  }

  /**
   * List authorized signers for the DAO's multisig.
   * 
   * Accessible by: All DAO members
   * 
   * @param daoId - DAO identifier
   * @returns MultisigSignersResponse
   */
  async getSigners(daoId: string): Promise<MultisigSignersResponse> {
    try {
      const response = await fetch(
        `${this.baseUrl}/${daoId}/treasury/multisig/signers`,
        {
          method: 'GET',
          headers: this.getHeaders(),
        }
      );

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error?.error || 'Failed to fetch signers');
      }

      return await response.json();
    } catch (error: any) {
      console.error('Signers fetch error:', error);
      throw error;
    }
  }

  /**
   * Fetch available Chama timelock presets and active on-chain timelock parameters.
   */
  async getTimelockPresets(daoId: string): Promise<{
    success: boolean;
    daoId: string;
    daoType: string;
    currentOnchain: {
      smallTransferLimitWei: string | null;
      smallTransferLimitCusd: number | null;
      smallTransferDelaySeconds: number | null;
      largeTransferDelaySeconds: number | null;
    } | null;
    presets: Record<string, ChamaTimelockPreset>;
  }> {
    const response = await fetch(
      `${this.baseUrl}/${daoId}/treasury/multisig/timelocks/presets`,
      {
        method: 'GET',
        headers: this.getHeaders(),
      }
    );
    if (!response.ok) {
      const error = await response.json();
      throw new Error(error?.error || 'Failed to load timelock presets');
    }
    return await response.json();
  }

  /**
   * Propose a ChamaTreasury SET_TIMELOCKS governance update via the signer's connected wallet
   * (supports preset, % of pot/target, or explicit KES/cUSD caps).
   */
  async proposeTimelocksUpdate(
    daoId: string,
    input: TimelocksUpdateInput
  ): Promise<{ success: boolean; approvalId: string; onChainProposalId: string }> {
    const configRes = await this.getConfig(daoId);
    const treasuryAddress = configRes.config.chamaTreasuryAddress;
    const chainId = configRes.config.chainId;
    if (!treasuryAddress || !chainId) {
      throw new Error('Deploy the DAO ChamaTreasury before updating timelocks');
    }

    const { signerAddress: proposerAddress, publicClient, walletClient, contractAddress, abi } =
      await this.getTreasurySigner(chainId, treasuryAddress);

    const prepareRes = await fetch(
      `${this.baseUrl}/${daoId}/treasury/multisig/timelocks/prepare`,
      {
        method: 'POST',
        headers: this.getHeaders(),
        body: JSON.stringify({ ...input, proposerAddress }),
      }
    );
    if (!prepareRes.ok) {
      const err = await prepareRes.json();
      throw new Error(err?.error || 'Failed to prepare timelock update');
    }
    const prepared = await prepareRes.json();

    const [action, target, target2, limitWei, smallDelay, largeDelay, reason] = prepared.transaction.args;
    const hash = await walletClient.writeContract({
      account: proposerAddress,
      chain: null,
      address: contractAddress,
      abi,
      functionName: 'proposeAdmin',
      args: [
        Number(action),
        target as `0x${string}`,
        target2 as `0x${string}`,
        BigInt(limitWei),
        BigInt(smallDelay),
        BigInt(largeDelay),
        String(reason),
      ],
    });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (!receipt || receipt.status !== 'success') {
      throw new Error('On-chain timelock proposal transaction failed to confirm');
    }

    const recordRes = await fetch(
      `${this.baseUrl}/${daoId}/treasury/multisig/timelocks/record`,
      {
        method: 'POST',
        headers: this.getHeaders(),
        body: JSON.stringify({
          transactionHash: hash,
          proposerAddress,
          smallTransferLimitWei: prepared.resolvedConfig.smallTransferLimitWei,
          smallTransferDelaySeconds: prepared.resolvedConfig.smallTransferDelaySeconds,
          largeTransferDelaySeconds: prepared.resolvedConfig.largeTransferDelaySeconds,
          reason: prepared.reason,
          resolvedConfig: prepared.resolvedConfig,
        }),
      }
    );
    if (!recordRes.ok) {
      const err = await recordRes.json();
      throw new Error(err?.error || 'Failed to record confirmed timelock proposal');
    }
    return await recordRes.json();
  }
}

// ────────────────────────────────────────────────────────────────────────────────
// SINGLETON EXPORT
// ────────────────────────────────────────────────────────────────────────────────

export const multisigTreasuryAPI = new MultisigTreasuryAPI();

export default multisigTreasuryAPI;
