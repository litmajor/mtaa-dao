import { ethers } from 'ethers';
import { verifiedDecimals } from './assetRegistry';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { Logger } from '../utils/logger';
import { AppError, ValidationError } from '../middleware/errorHandler';
import { db } from '../db';
import { multisigWallets, treasuryMultisigTransactions } from '../../shared/schema';

const CHAMA_TREASURY_ABI = [
  'function proposeWithdrawal(address recipient, uint256 amount, uint256 amountKES, string reason, uint8 proposalType, uint256 strategyId) returns (uint256 proposalId)',
  'function proposeAdmin(uint8 action, address target, address target2, uint256 a, uint256 b, uint256 c, string text) returns (uint256 proposalId)',
  'function confirmProposal(uint256 proposalId)',
  'function executeProposal(uint256 proposalId)',
  'function cancelProposal(uint256 proposalId)',
  'function getProposal(uint256 proposalId) view returns (uint8 proposalType, address proposedBy, address recipient, uint256 amount, uint256 amountKES, string reason, uint8 status, uint256 confirmations, uint256 executableAfter, bool cancelled, uint256 loanApyBp)',
  'function getProposalMeta(uint256 proposalId) view returns (uint8 kind, uint256 required, uint256 epoch, uint256 expiresAt, uint256 cancelVotes, bool stale, bool expired)',
  'function signerEpoch() view returns (uint256)',
  'function VERSION() view returns (uint256)',
  'function getSigners() view returns (address[])',
  'function requiredSignatures() view returns (uint256)',
  'function mode() view returns (uint8)',
  'function stablecoin() view returns (address)',
  'function protocolFeeBps() view returns (uint256)',
  'function smallTransferLimit() view returns (uint256)',
  'function smallTransferDelay() view returns (uint256)',
  'function largeTransferDelay() view returns (uint256)',
  'event ProposalCreated(uint256 indexed proposalId, uint8 proposalType, address indexed proposedBy, address indexed recipient, uint256 amount, uint256 executableAfter)',
  'event AdminProposalCreated(uint256 indexed proposalId, uint8 action, address indexed proposedBy, address target, address target2, uint256 a, uint256 b, uint256 c)',
  'event ProposalConfirmed(uint256 indexed proposalId, address indexed confirmedBy, uint256 totalConfirmations)',
  'event ProposalExecuted(uint256 indexed proposalId, address indexed executedBy, address indexed recipient, uint256 amount)',
  'event ProposalCancelled(uint256 indexed proposalId, address indexed cancelledBy)',
  'event TimelockUpdated(uint256 smallTransferLimit, uint256 smallTransferDelay, uint256 largeTransferDelay)'
] as const;

const ERC20_TRANSFER_ABI = [
  'event Transfer(address indexed from, address indexed to, uint256 value)',
  'function balanceOf(address account) view returns (uint256)',
  'function decimals() view returns (uint8)',
] as const;

const FACTORY_ABI = [
  'function stablecoin() view returns (address)',
  'function defaultFastLaneCap() view returns (uint256)',
  'function defaultFastLaneBps() view returns (uint256)',
  'function deployTreasury(string chamaName, string daoId, address[] signers, string[] signerNames, uint256 requiredSignatures, uint8 daoType) returns (address treasury)',
  'function deployTreasuryCustom(string chamaName, string daoId, address[] signers, string[] signerNames, uint256 requiredSignatures, uint8 daoType, uint256 smallTransferLimit, uint256 smallTransferDelay, uint256 largeTransferDelay, uint256 fastLaneCap, uint256 fastLaneBps) returns (address treasury)',
  'event TreasuryDeployed(address indexed treasury, string indexed daoId, string chamaName, address indexed deployer, uint8 daoType, uint256 deploymentFee, uint256 timestamp)'
] as const;

export const CHAMA_ADMIN_ACTION_SET_TIMELOCKS = 4;

const TREASURY_INTERFACE = new ethers.Interface(CHAMA_TREASURY_ABI);
const FACTORY_INTERFACE = new ethers.Interface(FACTORY_ABI);
const SUPPORTED_EVENT_NAMES = [
  'ProposalCreated',
  'ProposalConfirmed',
  'ProposalExecuted',
  'ProposalCancelled',
] as const;

export type TreasuryContractEvent =
  | {
      eventType: 'ProposalCreated';
      proposalId: string;
      proposalType: number;
      proposedBy: string;
      recipient: string;
      amount: string;
      executableAfter: string;
      transactionHash: string;
      blockNumber: number;
      blockHash: string;
      logIndex: number;
    }
  | {
      eventType: 'ProposalConfirmed';
      proposalId: string;
      confirmedBy: string;
      totalConfirmations: string;
      transactionHash: string;
      blockNumber: number;
      blockHash: string;
      logIndex: number;
    }
  | {
      eventType: 'ProposalExecuted';
      proposalId: string;
      executedBy: string;
      recipient: string;
      amount: string;
      transactionHash: string;
      blockNumber: number;
      blockHash: string;
      logIndex: number;
    }
  | {
      eventType: 'ProposalCancelled';
      proposalId: string;
      cancelledBy: string;
      transactionHash: string;
      blockNumber: number;
      blockHash: string;
      logIndex: number;
    };

export interface TreasuryOnchainServiceOptions {
  rpcUrl?: string;
  chainId?: number;
  factoryAddress?: string;
  signer?: ethers.Signer;
  privateKeyProvider?: () => string | undefined;
  confirmationDepth?: number;
  rpcTimeoutMs?: number;
  rpcRetries?: number;
}

export interface TreasuryDeploymentOptions {
  chamaName: string;
  signerNames: string[];
  daoType: number;
  smallTransferLimit?: string | bigint;
  smallTransferDelay?: number;
  largeTransferDelay?: number;
  fastLaneCap?: string | bigint;
  fastLaneBps?: number;
}

export interface ProposeWithdrawalOptions {
  recipient: string;
  amount: string;
  amountKES: string;
  reason: string;
  proposalType: number;
  strategyId?: string;
}

export interface TreasuryProposalState {
  proposalType: number;
  proposedBy: string;
  recipient: string;
  amount: string;
  amountKES: string;
  reason: string;
  status: number;
  confirmations: string;
  executableAfter: string;
  cancelled: boolean;
  loanApyBp: string;
  requiredApprovals: string;
}

/**
 * Low-level client for the repository's ChamaTreasury and ChamaTreasuryFactory
 * contracts. Provider construction and signer loading are lazy so importing
 * read-only services does not require a signing key or an RPC connection.
 */
export class TreasuryOnchainService {
  private provider?: ethers.JsonRpcProvider;
  private signer?: ethers.Signer;
  private configuredChainId?: number;
  private readonly rpcUrl?: string;
  private readonly factoryAddress?: string;
  private readonly privateKeyProvider: () => string | undefined;
  private readonly confirmationDepth: number;
  private readonly rpcTimeoutMs: number;
  private readonly rpcRetries: number;
  private logger = new Logger('TreasuryOnchainService');

  constructor(options: TreasuryOnchainServiceOptions = {}) {
    this.rpcUrl = options.rpcUrl ?? process.env.CELO_RPC_URL ?? process.env.CELO_ALFAJORES_RPC_URL;
    this.factoryAddress = options.factoryAddress ?? process.env.CHAMA_FACTORY_CONTRACT_ADDRESS;
    this.configuredChainId = options.chainId;

    if (this.configuredChainId === undefined && process.env.CHAIN_ID !== undefined) {
      const parsedChainId = Number(process.env.CHAIN_ID);
      if (!Number.isSafeInteger(parsedChainId) || parsedChainId <= 0) {
        throw new ValidationError('CHAIN_ID must be a positive safe integer');
      }
      this.configuredChainId = parsedChainId;
    }

    this.signer = options.signer;
    this.privateKeyProvider =
      options.privateKeyProvider ??
      (() => process.env.CELO_ALFAJORES_PRIVATE_KEY || process.env.CELO_MAINNET_PRIVATE_KEY);

    this.confirmationDepth = this.positiveInteger(
      options.confirmationDepth,
      'TREASURY_CONFIRMATION_DEPTH',
      2
    );
    this.rpcTimeoutMs = this.positiveInteger(
      options.rpcTimeoutMs,
      'TREASURY_RPC_TIMEOUT_MS',
      15_000
    );
    this.rpcRetries = this.positiveInteger(
      options.rpcRetries,
      'TREASURY_RPC_RETRIES',
      2,
      true
    );
  }

  // -------------------------------------------------------------------------
  // Internal helpers
  // -------------------------------------------------------------------------

  private positiveInteger(
    value: number | undefined,
    name: string,
    fallback: number,
    allowZero = false
  ): number {
    const result = value ?? Number(process.env[name] ?? fallback);
    if (!Number.isSafeInteger(result) || result < (allowZero ? 0 : 1)) {
      throw new ValidationError(
        `${name} must be a ${allowZero ? 'non-negative' : 'positive'} safe integer`
      );
    }
    return result;
  }

  private parseUnsignedInteger(value: string, label: string): bigint {
    try {
      const parsed = BigInt(value);
      if (parsed < 0n) throw new Error('negative');
      return parsed;
    } catch {
      throw new ValidationError(`${label} must be a non-negative integer`);
    }
  }

  private getProvider(): ethers.JsonRpcProvider {
    if (!this.provider) {
      if (!this.rpcUrl) {
        throw new AppError(
          'CELO_RPC_URL or CELO_ALFAJORES_RPC_URL must be set for RPC operations',
          500
        );
      }
      const request = new ethers.FetchRequest(this.rpcUrl);
      request.timeout = this.rpcTimeoutMs;
      this.provider = new ethers.JsonRpcProvider(request);
    }
    return this.provider;
  }

  private getSigner(): ethers.Signer {
    if (this.signer) return this.signer;

    const privateKey = this.privateKeyProvider();
    if (!privateKey) {
      throw new AppError(
        'A signer or CELO_ALFAJORES_PRIVATE_KEY/CELO_MAINNET_PRIVATE_KEY is required for write operations',
        500
      );
    }
    this.signer = new ethers.Wallet(privateKey, this.getProvider());
    return this.signer;
  }

  private async withRpcRetry<T>(operation: () => Promise<T>, label: string): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= this.rpcRetries; attempt += 1) {
      try {
        return await operation();
      } catch (error) {
        lastError = error;
        if (attempt < this.rpcRetries) {
          const delay = Math.min(
            250 * 2 ** attempt + Math.floor(Math.random() * 150),
            3_000
          );
          this.logger.warn(`${label} failed; retrying (${attempt + 1}/${this.rpcRetries})`);
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
      }
    }
    this.logger.error(
      `${label} failed after ${this.rpcRetries + 1} attempts: ${this.errorMessage(lastError)}`
    );
    throw new AppError(`${label} failed: ${this.errorMessage(lastError)}`, 503);
  }

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  private validateContractAddress(address: string, label = 'contract'): void {
    if (!ethers.isAddress(address)) {
      throw new ValidationError(`Invalid ${label} address`);
    }
  }

  private validateProposalId(proposalId: string | number): bigint {
    try {
      const parsed = BigInt(proposalId);
      if (parsed < 0n) throw new Error('negative');
      return parsed;
    } catch {
      throw new ValidationError('Proposal ID must be a non-negative integer');
    }
  }

  private async waitForConfirmations(
    transactionHash: string
  ): Promise<ethers.TransactionReceipt> {
    const receipt = await this.getProvider().waitForTransaction(
      transactionHash,
      this.confirmationDepth,
      this.rpcTimeoutMs
    );
    if (!receipt) {
      throw new AppError(
        `Transaction ${transactionHash} was not confirmed within ${this.rpcTimeoutMs}ms`,
        503
      );
    }
    if (receipt.status !== 1) {
      throw new AppError(`Transaction ${transactionHash} reverted on-chain`, 409);
    }
    return receipt;
  }

  private async sendContractCall(
    contract: ethers.Contract,
    methodName: string,
    args: readonly (string | bigint | number | string[])[],
    label: string
  ): Promise<ethers.TransactionResponse> {
    const method = contract.getFunction(methodName);
    const gasEstimate = await this.withRpcRetry(
      () => method.estimateGas(...args),
      `Estimate gas for ${label}`
    );
    const feeData = await this.withRpcRetry(
      () => this.getProvider().getFeeData(),
      `Read fee data for ${label}`
    );

    const feeOverrides: ethers.TransactionRequest = {
      gasLimit: gasEstimate + gasEstimate / 5n, // +20 % buffer
    };

    if (feeData.maxFeePerGas !== null && feeData.maxPriorityFeePerGas !== null) {
      feeOverrides.maxFeePerGas = feeData.maxFeePerGas;
      feeOverrides.maxPriorityFeePerGas = feeData.maxPriorityFeePerGas;
    } else if (feeData.gasPrice !== null) {
      feeOverrides.gasPrice = feeData.gasPrice;
    }

    return method(...args, feeOverrides);
  }

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------

  async deployMultisigWallet(
    daoId: string,
    signers: string[],
    requiredSignatures: number,
    deployment: TreasuryDeploymentOptions
  ): Promise<{ contractAddress: string; txHash: string; gasUsed: string }> {
    if (!this.factoryAddress || !ethers.isAddress(this.factoryAddress)) {
      throw new AppError('CHAMA_FACTORY_CONTRACT_ADDRESS is missing or invalid', 500);
    }
    if (!daoId.trim() || !deployment.chamaName.trim()) {
      throw new ValidationError('DAO ID and chama name are required');
    }
    if (signers.length < 2 || signers.length > 10) {
      throw new ValidationError('ChamaTreasury requires between 2 and 10 signers');
    }
    if (
      new Set(signers.map((a) => a.toLowerCase())).size !== signers.length ||
      signers.some((a) => !ethers.isAddress(a))
    ) {
      throw new ValidationError('Signer addresses must be valid and unique');
    }
    if (
      !Number.isSafeInteger(requiredSignatures) ||
      requiredSignatures < 2 ||
      requiredSignatures > signers.length
    ) {
      throw new ValidationError('Required signatures must be between 2 and the signer count');
    }
    if (
      deployment.signerNames.length !== signers.length ||
      deployment.signerNames.some((n) => !n.trim())
    ) {
      throw new ValidationError('Provide one non-empty signer name for each signer address');
    }
    if (
      !Number.isSafeInteger(deployment.daoType) ||
      deployment.daoType < 0 ||
      deployment.daoType > 5
    ) {
      throw new ValidationError('DAO type must be an integer from 0 through 5');
    }

    try {
      const factory = new ethers.Contract(this.factoryAddress, FACTORY_ABI, this.getSigner());
      const useCustom =
        deployment.smallTransferLimit !== undefined ||
        deployment.smallTransferDelay !== undefined ||
        deployment.largeTransferDelay !== undefined ||
        deployment.fastLaneCap !== undefined ||
        deployment.fastLaneBps !== undefined;
      // When only the delays are customised, the limit stays at 50 whole tokens of the factory's own asset.
      const defaultSmallLimit = deployment.smallTransferLimit === undefined && useCustom
        ? 50n * 10n ** BigInt(await this.getTokenDecimals(ethers.getAddress(await factory.getFunction('stablecoin')())))
        : 0n;
      const transaction = useCustom
        ? await this.sendContractCall(
            factory,
            'deployTreasuryCustom',
            [
              deployment.chamaName,
              daoId,
              signers,
              deployment.signerNames,
              requiredSignatures,
              deployment.daoType,
              deployment.smallTransferLimit !== undefined ? BigInt(deployment.smallTransferLimit) : defaultSmallLimit,
              BigInt(deployment.smallTransferDelay ?? 3600),
              BigInt(deployment.largeTransferDelay ?? 86400),
              deployment.fastLaneCap !== undefined ? BigInt(deployment.fastLaneCap) : await factory.getFunction('defaultFastLaneCap')(),
              BigInt(deployment.fastLaneBps ?? await factory.getFunction('defaultFastLaneBps')()),
            ],
            `deploy custom treasury for DAO ${daoId}`
          )
        : await this.sendContractCall(
            factory,
            'deployTreasury',
            [
              deployment.chamaName,
              daoId,
              signers,
              deployment.signerNames,
              requiredSignatures,
              deployment.daoType,
            ],
            `deploy treasury for DAO ${daoId}`
          );
      const receipt = await this.waitForConfirmations(transaction.hash);

      let deployedAddress: string | undefined;
      for (const log of receipt.logs) {
        if (log.address.toLowerCase() !== this.factoryAddress.toLowerCase()) continue;
        const parsed = FACTORY_INTERFACE.parseLog(log);
        // Indexed dynamic strings are stored as keccak256 hashes in event topics.
        if (parsed?.name === 'TreasuryDeployed' && parsed.args.daoId === ethers.id(daoId)) {
          deployedAddress = parsed.args.treasury as string;
          break;
        }
      }

      if (!deployedAddress || !ethers.isAddress(deployedAddress)) {
        throw new AppError(
          `Factory transaction ${receipt.hash} confirmed but emitted no matching TreasuryDeployed event`,
          502
        );
      }

      this.logger.info(
        `Deployed treasury ${deployedAddress} for DAO ${daoId} (txHash: ${receipt.hash})`
      );
      return {
        contractAddress: ethers.getAddress(deployedAddress),
        txHash: receipt.hash,
        gasUsed: receipt.gasUsed.toString(),
      };
    } catch (error) {
      this.logger.error(`Error deploying treasury: ${this.errorMessage(error)}`);
      if (error instanceof AppError) throw error;
      throw new AppError(`Failed to deploy treasury: ${this.errorMessage(error)}`, 500);
    }
  }

  // Proposing, confirming, executing and cancelling are signed by each signer in their own wallet
  // (see treasurySignerService). This service holds no signing key for any of them: its signer is
  // used only to deploy a treasury through the factory.

  /**
   * ChamaTreasury approvals are on-chain calls to confirmProposal; the contract
   * does not accept detached signatures, so this legacy API intentionally fails.
   */
  async signProposal(_proposalHash: string): Promise<string> {
    throw new ValidationError(
      'ChamaTreasury does not accept detached proposal signatures. Use confirmProposal with an authorized signer.'
    );
  }

  async getProposalState(
    treasuryAddress: string,
    proposalId: string | number
  ): Promise<TreasuryProposalState> {
    this.validateContractAddress(treasuryAddress, 'treasury');
    const id = this.validateProposalId(proposalId);
    const contract = new ethers.Contract(
      treasuryAddress,
      CHAMA_TREASURY_ABI,
      this.getProvider()
    );
    const state = await this.withRpcRetry(
      () => contract.getFunction('getProposal')(id),
      `Read proposal ${id}`
    );
    const meta = await this.withRpcRetry(
      () => contract.getFunction('getProposalMeta')(id),
      `Read approval requirement for proposal ${id}`
    );
    const requiredApprovals = meta.required;
    return {
      proposalType: Number(state.proposalType),
      proposedBy: state.proposedBy,
      recipient: state.recipient,
      amount: state.amount.toString(),
      amountKES: state.amountKES.toString(),
      reason: state.reason,
      status: Number(state.status),
      confirmations: state.confirmations.toString(),
      executableAfter: state.executableAfter.toString(),
      cancelled: state.cancelled,
      loanApyBp: state.loanApyBp.toString(),
      requiredApprovals: BigInt(requiredApprovals).toString(),
    };
  }

  async getTreasuryRuntimeConfig(treasuryAddress: string): Promise<{
    mode: number;
    stablecoin: string;
    requiredSignatures: number;
    signers: string[];
    stablecoinDecimals: number;
    smallTransferLimit: string | null;
    smallTransferDelay: number | null;
    largeTransferDelay: number | null;
  }> {
    this.validateContractAddress(treasuryAddress, 'treasury');
    const contract = new ethers.Contract(treasuryAddress, CHAMA_TREASURY_ABI, this.getProvider());
    const [mode, stablecoin, requiredSignatures, signers, smallLimit, smallDelay, largeDelay] = await this.withRpcRetry(
      () => Promise.all([
        contract.getFunction('mode')(),
        contract.getFunction('stablecoin')(),
        contract.getFunction('requiredSignatures')(),
        contract.getFunction('getSigners')(),
        contract.getFunction('smallTransferLimit')().catch(() => null),
        contract.getFunction('smallTransferDelay')().catch(() => null),
        contract.getFunction('largeTransferDelay')().catch(() => null),
      ]),
      `Read treasury configuration for ${treasuryAddress}`
    );
    if (!ethers.isAddress(stablecoin)) {
      throw new AppError(`Treasury ${treasuryAddress} returned an invalid stablecoin address`, 502);
    }
    const stablecoinDecimals = await this.getTokenDecimals(ethers.getAddress(stablecoin));
    return {
      mode: Number(mode),
      stablecoin: ethers.getAddress(stablecoin),
      stablecoinDecimals,
      requiredSignatures: Number(requiredSignatures),
      signers: (signers as string[]).map((signer) => ethers.getAddress(signer)),
      smallTransferLimit: smallLimit !== null ? BigInt(smallLimit).toString() : null,
      smallTransferDelay: smallDelay !== null ? Number(smallDelay) : null,
      largeTransferDelay: largeDelay !== null ? Number(largeDelay) : null,
    };
  }

  private tokenDecimalsCache = new Map<string, number>();

  /** Decimals of the token a treasury holds. */
  async getTreasuryDecimals(treasuryAddress: string): Promise<number> {
    this.validateContractAddress(treasuryAddress, 'treasury');
    const contract = new ethers.Contract(treasuryAddress, CHAMA_TREASURY_ABI, this.getProvider());
    const token = await this.withRpcRetry(() => contract.getFunction('stablecoin')(), `Read stablecoin of ${treasuryAddress}`);
    return this.getTokenDecimals(ethers.getAddress(token));
  }

  /** Decimals of a settlement token, read from the token itself and checked against the approved asset list. */
  async getTokenDecimals(token: string): Promise<number> {
    const key = token.toLowerCase();
    const cached = this.tokenDecimalsCache.get(key);
    if (cached !== undefined) return cached;
    const contract = new ethers.Contract(token, ERC20_TRANSFER_ABI, this.getProvider());
    const raw = await this.withRpcRetry(() => contract.getFunction('decimals')(), `Read decimals of ${token}`);
    const decimals = verifiedDecimals(token, Number(raw));
    this.tokenDecimalsCache.set(key, decimals);
    return decimals;
  }

  prepareSetTimelocksTransaction(
    treasuryAddress: string,
    params: {
      smallTransferLimitWei: string | bigint;
      smallTransferDelaySeconds: number;
      largeTransferDelaySeconds: number;
      reason: string;
    }
  ): {
    to: string;
    data: string;
    method: 'proposeAdmin';
    action: number;
    args: [number, string, string, string, number, number, string];
  } {
    this.validateContractAddress(treasuryAddress, 'treasury');
    const smallLimitWei = BigInt(params.smallTransferLimitWei).toString();
    const args: [number, string, string, string, number, number, string] = [
      CHAMA_ADMIN_ACTION_SET_TIMELOCKS,
      ethers.ZeroAddress,
      ethers.ZeroAddress,
      smallLimitWei,
      params.smallTransferDelaySeconds,
      params.largeTransferDelaySeconds,
      params.reason,
    ];
    const data = TREASURY_INTERFACE.encodeFunctionData('proposeAdmin', [
      CHAMA_ADMIN_ACTION_SET_TIMELOCKS,
      ethers.ZeroAddress,
      ethers.ZeroAddress,
      BigInt(smallLimitWei),
      BigInt(params.smallTransferDelaySeconds),
      BigInt(params.largeTransferDelaySeconds),
      params.reason,
    ]);
    return {
      to: ethers.getAddress(treasuryAddress),
      data,
      method: 'proposeAdmin',
      action: CHAMA_ADMIN_ACTION_SET_TIMELOCKS,
      args,
    };
  }

  async verifyAdminTimelockProposalCreated(
    treasuryAddress: string,
    transactionHash: string,
    expected: {
      smallTransferLimitWei: string;
      smallTransferDelaySeconds: number;
      largeTransferDelaySeconds: number;
      reason: string;
      proposedBy: string;
    }
  ): Promise<{
    proposalId: string;
    proposedBy: string;
    transactionHash: string;
    confirmations: string;
    requiredApprovals: string;
    executableAfter: string;
  }> {
    this.validateContractAddress(treasuryAddress, 'treasury');
    this.validateContractAddress(expected.proposedBy, 'proposer');
    if (!ethers.isHexString(transactionHash, 32)) {
      throw new ValidationError('Invalid transaction hash');
    }

    const receipt = await this.waitForConfirmations(transactionHash);
    if (!receipt.to || receipt.to.toLowerCase() !== treasuryAddress.toLowerCase()) {
      throw new ValidationError('Admin proposal transaction does not target the DAO treasury');
    }
    const transaction = await this.getProvider().getTransaction(receipt.hash);
    const parsedTx = transaction
      ? TREASURY_INTERFACE.parseTransaction({ data: transaction.data, value: transaction.value })
      : null;

    const expectedLimit = BigInt(expected.smallTransferLimitWei);
    const expectedSmallDelay = BigInt(expected.smallTransferDelaySeconds);
    const expectedLargeDelay = BigInt(expected.largeTransferDelaySeconds);

    if (
      !transaction ||
      !parsedTx ||
      parsedTx.name !== 'proposeAdmin' ||
      Number(parsedTx.args.action) !== CHAMA_ADMIN_ACTION_SET_TIMELOCKS ||
      parsedTx.args.a !== expectedLimit ||
      parsedTx.args.b !== expectedSmallDelay ||
      parsedTx.args.c !== expectedLargeDelay ||
      parsedTx.args.text !== expected.reason ||
      transaction.from.toLowerCase() !== expected.proposedBy.toLowerCase()
    ) {
      throw new ValidationError('Admin proposal transaction does not match the requested timelock settings');
    }

    const adminLog = receipt.logs
      .filter((log) => log.address.toLowerCase() === treasuryAddress.toLowerCase())
      .map((log) => TREASURY_INTERFACE.parseLog(log))
      .find((log) =>
        log?.name === 'AdminProposalCreated' &&
        Number(log.args.action) === CHAMA_ADMIN_ACTION_SET_TIMELOCKS &&
        log.args.proposedBy.toLowerCase() === expected.proposedBy.toLowerCase() &&
        log.args.a === expectedLimit &&
        log.args.b === expectedSmallDelay &&
        log.args.c === expectedLargeDelay
      );

    if (!adminLog) {
      throw new ValidationError('Receipt does not contain the matching AdminProposalCreated event');
    }

    const proposalId = adminLog.args.proposalId.toString();
    const proposalState = await this.getProposalState(treasuryAddress, proposalId);
    if (
      proposalState.cancelled ||
      proposalState.proposedBy.toLowerCase() !== expected.proposedBy.toLowerCase() ||
      proposalState.reason !== expected.reason
    ) {
      throw new ValidationError('On-chain admin proposal state does not match the recorded transaction');
    }

    return {
      proposalId,
      proposedBy: ethers.getAddress(adminLog.args.proposedBy),
      transactionHash: receipt.hash,
      confirmations: proposalState.confirmations,
      requiredApprovals: proposalState.requiredApprovals,
      executableAfter: proposalState.executableAfter,
    };
  }

  async verifyAdminProposalExecution(
    treasuryAddress: string,
    expected: {
      proposalId: string;
      transactionHash: string;
      expectedAction?: 'SET_TIMELOCKS';
    }
  ): Promise<{ receipt: ethers.TransactionReceipt; executedBy: string }> {
    this.validateContractAddress(treasuryAddress, 'treasury');
    const proposalId = this.validateProposalId(expected.proposalId);
    if (!ethers.isHexString(expected.transactionHash, 32)) {
      throw new ValidationError('Invalid transaction hash');
    }

    const receipt = await this.waitForConfirmations(expected.transactionHash);
    if (!receipt.to || receipt.to.toLowerCase() !== treasuryAddress.toLowerCase()) {
      throw new ValidationError('Execution transaction does not target the DAO treasury');
    }

    const parsedLogs = receipt.logs
      .filter((log) => log.address.toLowerCase() === treasuryAddress.toLowerCase())
      .map((log) => TREASURY_INTERFACE.parseLog(log));

    const execution = parsedLogs.find(
      (log) => log?.name === 'ProposalExecuted' && log.args.proposalId === proposalId
    );
    if (!execution) {
      throw new ValidationError('Receipt does not contain the matching ProposalExecuted event');
    }

    if (expected.expectedAction === 'SET_TIMELOCKS') {
      const timelockUpdated = parsedLogs.find((log) => log?.name === 'TimelockUpdated');
      if (!timelockUpdated) {
        throw new ValidationError('Execution receipt is missing the expected TimelockUpdated event');
      }
    }

    const transaction = await this.getProvider().getTransaction(receipt.hash);
    const executor = ethers.getAddress(execution.args.executedBy);
    if (!transaction || transaction.from.toLowerCase() !== executor.toLowerCase()) {
      throw new ValidationError('Execution event signer does not match the transaction sender');
    }

    const proposalState = await this.getProposalState(treasuryAddress, expected.proposalId);
    if (proposalState.status !== 2 || proposalState.cancelled) {
      throw new ValidationError('On-chain admin proposal is not marked executed');
    }

    return { receipt, executedBy: executor };
  }

  async getTreasuryStablecoinBalance(treasuryAddress: string): Promise<string> {
    const config = await this.getTreasuryRuntimeConfig(treasuryAddress);
    const token = new ethers.Contract(config.stablecoin, ERC20_TRANSFER_ABI, this.getProvider());
    const balance = await this.withRpcRetry(
      () => token.getFunction('balanceOf')(treasuryAddress),
      `Read stablecoin balance for treasury ${treasuryAddress}`
    );
    return BigInt(balance).toString();
  }

  async verifyProposalCreated(
    treasuryAddress: string,
    transactionHash: string,
    expected: { recipient: string; amount: string; reason: string; proposedBy: string }
  ): Promise<{
    proposalId: string;
    proposedBy: string;
    transactionHash: string;
    confirmations: string;
    requiredApprovals: string;
  }> {
    this.validateContractAddress(treasuryAddress, 'treasury');
    this.validateContractAddress(expected.recipient, 'recipient');
    this.validateContractAddress(expected.proposedBy, 'proposer');
    if (!ethers.isHexString(transactionHash, 32)) {
      throw new ValidationError('Invalid transaction hash');
    }

    const receipt = await this.waitForConfirmations(transactionHash);
    if (!receipt.to || receipt.to.toLowerCase() !== treasuryAddress.toLowerCase()) {
      throw new ValidationError('Proposal transaction does not target the DAO treasury');
    }
    const transaction = await this.getProvider().getTransaction(receipt.hash);
    const parsedTransaction = transaction
      ? TREASURY_INTERFACE.parseTransaction({ data: transaction.data, value: transaction.value })
      : null;
    const { stablecoinDecimals } = await this.getTreasuryRuntimeConfig(treasuryAddress);
    const expectedAmount = ethers.parseUnits(expected.amount, stablecoinDecimals);
    if (
      !transaction ||
      !parsedTransaction ||
      parsedTransaction.name !== 'proposeWithdrawal' ||
      parsedTransaction.args.recipient.toLowerCase() !== expected.recipient.toLowerCase() ||
      parsedTransaction.args.amount !== expectedAmount ||
      parsedTransaction.args.amountKES !== 0n ||
      parsedTransaction.args.reason !== expected.reason ||
      parsedTransaction.args.proposalType !== 0n ||
      transaction.from.toLowerCase() !== expected.proposedBy.toLowerCase()
    ) {
      throw new ValidationError('Proposal transaction does not match the requested withdrawal');
    }

    const proposalLog = receipt.logs
      .filter((log) => log.address.toLowerCase() === treasuryAddress.toLowerCase())
      .map((log) => TREASURY_INTERFACE.parseLog(log))
      .find((log) =>
        log?.name === 'ProposalCreated' &&
        log.args.proposalType === 0n &&
        log.args.recipient.toLowerCase() === expected.recipient.toLowerCase() &&
        log.args.amount === expectedAmount &&
        log.args.proposedBy.toLowerCase() === expected.proposedBy.toLowerCase()
      );
    if (!proposalLog) {
      throw new ValidationError('Receipt does not contain the matching withdrawal proposal event');
    }
    if (!ethers.isAddress(proposalLog.args.proposedBy)) {
      throw new ValidationError('Proposal event contains an invalid proposer address');
    }

    const proposalId = proposalLog.args.proposalId.toString();
    const proposalState = await this.getProposalState(treasuryAddress, proposalId);
    if (
      proposalState.cancelled ||
      proposalState.recipient.toLowerCase() !== expected.recipient.toLowerCase() ||
      BigInt(proposalState.amount) !== expectedAmount ||
      proposalState.reason !== expected.reason ||
      proposalState.proposedBy.toLowerCase() !== expected.proposedBy.toLowerCase()
    ) {
      throw new ValidationError('On-chain proposal state does not match the requested withdrawal');
    }

    return {
      proposalId,
      proposedBy: ethers.getAddress(proposalLog.args.proposedBy),
      transactionHash: receipt.hash,
      confirmations: proposalState.confirmations,
      requiredApprovals: proposalState.requiredApprovals,
    };
  }

  async verifyProposalConfirmation(
    treasuryAddress: string,
    transactionHash: string,
    proposalId: string,
  ): Promise<{ confirmedBy: string; totalConfirmations: number; transactionHash: string }> {
    this.validateContractAddress(treasuryAddress, 'treasury');
    const id = this.validateProposalId(proposalId);
    if (!ethers.isHexString(transactionHash, 32)) {
      throw new ValidationError('Invalid transaction hash');
    }

    const receipt = await this.waitForConfirmations(transactionHash);
    if (!receipt.to || receipt.to.toLowerCase() !== treasuryAddress.toLowerCase()) {
      throw new ValidationError('Confirmation transaction does not target the DAO treasury');
    }
    const transaction = await this.getProvider().getTransaction(receipt.hash);
    const parsedTransaction = transaction
      ? TREASURY_INTERFACE.parseTransaction({ data: transaction.data, value: transaction.value })
      : null;
    if (
      !transaction ||
      !parsedTransaction ||
      parsedTransaction.name !== 'confirmProposal' ||
      parsedTransaction.args.proposalId !== id
    ) {
      throw new ValidationError('Transaction is not a confirmation for this proposal');
    }
    const confirmation = receipt.logs
      .filter((log) => log.address.toLowerCase() === treasuryAddress.toLowerCase())
      .map((log) => TREASURY_INTERFACE.parseLog(log))
      .find((log) => log?.name === 'ProposalConfirmed' && log.args.proposalId === id);
    if (!confirmation) {
      throw new ValidationError('Receipt does not contain a confirmation for this proposal');
    }
    const runtimeConfig = await this.getTreasuryRuntimeConfig(treasuryAddress);
    const confirmedBy = ethers.getAddress(confirmation.args.confirmedBy);
    if (transaction.from.toLowerCase() !== confirmedBy.toLowerCase()) {
      throw new ValidationError('Confirmation event signer does not match the transaction sender');
    }
    if (!runtimeConfig.signers.some((signer) => signer.toLowerCase() === confirmedBy.toLowerCase())) {
      throw new ValidationError('Confirmation event was emitted by an address that is not a treasury signer');
    }

    const state = await this.getProposalState(treasuryAddress, proposalId);
    const totalConfirmations = Number(confirmation.args.totalConfirmations);
    if (Number(state.confirmations) < totalConfirmations) {
      throw new ValidationError('On-chain proposal state is behind the confirmation receipt');
    }
    return { confirmedBy, totalConfirmations, transactionHash: receipt.hash };
  }

  async verifyProposalCancellation(
    treasuryAddress: string,
    transactionHash: string,
    proposalId: string,
  ): Promise<{ cancelledBy: string; transactionHash: string }> {
    this.validateContractAddress(treasuryAddress, 'treasury');
    const id = this.validateProposalId(proposalId);
    if (!ethers.isHexString(transactionHash, 32)) {
      throw new ValidationError('Invalid transaction hash');
    }

    const receipt = await this.waitForConfirmations(transactionHash);
    if (!receipt.to || receipt.to.toLowerCase() !== treasuryAddress.toLowerCase()) {
      throw new ValidationError('Cancellation transaction does not target the DAO treasury');
    }
    const transaction = await this.getProvider().getTransaction(receipt.hash);
    const parsedTransaction = transaction
      ? TREASURY_INTERFACE.parseTransaction({ data: transaction.data, value: transaction.value })
      : null;
    if (
      !transaction ||
      !parsedTransaction ||
      parsedTransaction.name !== 'cancelProposal' ||
      parsedTransaction.args.proposalId !== id
    ) {
      throw new ValidationError('Transaction is not a cancellation for this proposal');
    }
    const cancellation = receipt.logs
      .filter((log) => log.address.toLowerCase() === treasuryAddress.toLowerCase())
      .map((log) => TREASURY_INTERFACE.parseLog(log))
      .find((log) => log?.name === 'ProposalCancelled' && log.args.proposalId === id);
    if (!cancellation) {
      throw new ValidationError('Receipt does not contain a cancellation for this proposal');
    }
    const state = await this.getProposalState(treasuryAddress, proposalId);
    if (!state.cancelled || state.status !== 3) {
      throw new ValidationError('On-chain proposal is not cancelled');
    }
    const cancelledBy = ethers.getAddress(cancellation.args.cancelledBy);
    if (transaction.from.toLowerCase() !== cancelledBy.toLowerCase()) {
      throw new ValidationError('Cancellation event signer does not match the transaction sender');
    }
    return {
      cancelledBy,
      transactionHash: receipt.hash,
    };
  }

  async verifyProposalExecution(
    treasuryAddress: string,
    expected: {
      proposalId: string;
      recipient: string;
      amount: string;
      transactionHash: string;
      reason?: string;
      proposedBy?: string;
    }
  ): Promise<{ receipt: ethers.TransactionReceipt; netAmount: string; stablecoin: string; executedBy: string }> {
    this.validateContractAddress(treasuryAddress, 'treasury');
    this.validateContractAddress(expected.recipient, 'recipient');
    const proposalId = this.validateProposalId(expected.proposalId);
    if (!ethers.isHexString(expected.transactionHash, 32)) {
      throw new ValidationError('Invalid transaction hash');
    }

    const receipt = await this.waitForConfirmations(expected.transactionHash);
    if (!receipt.to || receipt.to.toLowerCase() !== treasuryAddress.toLowerCase()) {
      throw new ValidationError('Execution transaction does not target the DAO treasury');
    }

    const execution = receipt.logs
      .filter((log) => log.address.toLowerCase() === treasuryAddress.toLowerCase())
      .map((log) => TREASURY_INTERFACE.parseLog(log))
      .find((log) =>
        log?.name === 'ProposalExecuted' &&
        log.args.proposalId === proposalId &&
        log.args.recipient.toLowerCase() === expected.recipient.toLowerCase()
      );
    if (!execution) {
      throw new ValidationError('Receipt does not contain the matching ProposalExecuted event');
    }
    const transaction = await this.getProvider().getTransaction(receipt.hash);
    const executor = ethers.getAddress(execution.args.executedBy);
    if (!transaction || transaction.from.toLowerCase() !== executor.toLowerCase()) {
      throw new ValidationError('Execution event signer does not match the transaction sender');
    }

    const runtimeConfig = await this.getTreasuryRuntimeConfig(treasuryAddress);
    const expectedAmount = ethers.parseUnits(expected.amount, runtimeConfig.stablecoinDecimals);
    if (execution.args.amount !== expectedAmount) {
      throw new ValidationError('Executed amount does not match the approved withdrawal');
    }

    if (runtimeConfig.mode !== 1) {
      throw new ValidationError('Treasury is in ledger-only mode; no funds were settled');
    }

    const treasuryContract = new ethers.Contract(
      treasuryAddress,
      CHAMA_TREASURY_ABI,
      this.getProvider()
    );
    const feeBps = BigInt(await this.withRpcRetry(
      () => treasuryContract.getFunction('protocolFeeBps')(),
      `Read treasury fee for ${treasuryAddress}`
    ));
    if (feeBps < 0n || feeBps > 10_000n) {
      throw new AppError('Treasury returned an invalid protocol fee', 502);
    }
    const expectedNetAmount = expectedAmount * (10_000n - feeBps) / 10_000n;
    const transferInterface = new ethers.Interface(ERC20_TRANSFER_ABI);
    const hasMatchingTransfer = receipt.logs.some((log) => {
      if (log.address.toLowerCase() !== runtimeConfig.stablecoin.toLowerCase()) return false;
      const transfer = transferInterface.parseLog(log);
      return transfer?.name === 'Transfer' &&
        transfer.args.from.toLowerCase() === treasuryAddress.toLowerCase() &&
        transfer.args.to.toLowerCase() === expected.recipient.toLowerCase() &&
        transfer.args.value === expectedNetAmount;
    });
    if (!hasMatchingTransfer) {
      throw new ValidationError(
        'Execution receipt contains no matching stablecoin transfer from the treasury to the recipient'
      );
    }

    const proposalState = await this.getProposalState(treasuryAddress, expected.proposalId);
    if (
      proposalState.status !== 2 ||
      proposalState.cancelled ||
      proposalState.proposalType !== 0 ||
      proposalState.recipient.toLowerCase() !== expected.recipient.toLowerCase() ||
      BigInt(proposalState.amount) !== expectedAmount ||
      (expected.reason !== undefined && proposalState.reason !== expected.reason) ||
      (expected.proposedBy !== undefined &&
        proposalState.proposedBy.toLowerCase() !== expected.proposedBy.toLowerCase())
    ) {
      throw new ValidationError('On-chain proposal state does not match the settled withdrawal');
    }

    return {
      receipt,
      netAmount: expectedNetAmount.toString(),
      stablecoin: runtimeConfig.stablecoin,
      executedBy: executor,
    };
  }

  async recordBlockchainExecution(
    transactionId: string,
    submittedTxHash: string,
    contractAddress: string
  ): Promise<void> {
    this.validateContractAddress(contractAddress, 'treasury');
    if (!ethers.isHexString(submittedTxHash, 32)) {
      throw new ValidationError('Invalid transaction hash');
    }

    try {
      const [wallet] = await db
        .select({ id: multisigWallets.id })
        .from(multisigWallets)
        .where(sql`lower(${multisigWallets.contractAddress}) = lower(${contractAddress})`)
        .limit(1);

      if (!wallet) {
        throw new ValidationError(`No multisig wallet is registered for ${contractAddress}`);
      }

      const [treasuryTransaction] = await db
        .select()
        .from(treasuryMultisigTransactions)
        .where(
          and(
            eq(treasuryMultisigTransactions.id, transactionId),
            eq(treasuryMultisigTransactions.multisigWalletId, wallet.id)
          )
        )
        .limit(1);

      if (!treasuryTransaction) {
        throw new ValidationError(
          `No treasury transaction ${transactionId} belongs to ${contractAddress}`
        );
      }

      const currentMetadata = treasuryTransaction.metadata;
      const existingMetadata =
        typeof currentMetadata === 'object' && currentMetadata !== null
          ? (currentMetadata as Record<string, unknown>)
          : {};
      const proposalId = existingMetadata.onChainProposalId ?? existingMetadata.proposalId;
      if (proposalId === undefined) {
        throw new ValidationError('Treasury transaction has no verified on-chain proposal ID');
      }
      const proposedBy = existingMetadata.proposedByAddress ?? existingMetadata.proposerAddress;
      if (typeof proposedBy !== 'string' || !treasuryTransaction.recipient) {
        throw new ValidationError('Treasury transaction is missing its verified proposer or recipient');
      }

      const { receipt, netAmount, stablecoin } = await this.verifyProposalExecution(
        contractAddress,
        {
          proposalId: String(proposalId),
          recipient: treasuryTransaction.recipient,
          amount: treasuryTransaction.amount,
          transactionHash: submittedTxHash,
          reason: treasuryTransaction.purpose,
          proposedBy,
        }
      );
      if (treasuryTransaction.status === 'executed' && existingMetadata.executionTxHash === receipt.hash) return;
      if (
        treasuryTransaction.status !== 'submitted' &&
        treasuryTransaction.status !== 'approved'
      ) {
        throw new ValidationError(
          `Treasury transaction ${transactionId} is ${treasuryTransaction.status}, not executable`
        );
      }

      const metadata = {
        blockNumber: receipt.blockNumber,
        blockHash: receipt.blockHash,
        gasUsed: receipt.gasUsed.toString(),
        contractAddress: ethers.getAddress(contractAddress),
        executionTxHash: receipt.hash,
        stablecoin,
        netAmount,
        settlementVerified: true,
      };

      const [updated] = await db
        .update(treasuryMultisigTransactions)
        .set({
          executedAt: new Date(),
          status: 'executed',
          metadata: sql`COALESCE(${treasuryMultisigTransactions.metadata}, '{}'::jsonb) || ${JSON.stringify(
            metadata
          )}::jsonb`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(treasuryMultisigTransactions.id, transactionId),
            eq(treasuryMultisigTransactions.multisigWalletId, wallet.id),
            inArray(treasuryMultisigTransactions.status, ['submitted', 'approved'])
          )
        )
        .returning({ id: treasuryMultisigTransactions.id });

      if (!updated) {
        throw new AppError(
          `Treasury transaction ${transactionId} is no longer in submitted state`,
          409
        );
      }

      this.logger.info(
        `Recorded blockchain execution for transaction ${transactionId}: ${submittedTxHash}`
      );
    } catch (error) {
      this.logger.error(
        `Error recording blockchain execution: ${this.errorMessage(error)}`
      );
      if (error instanceof AppError) throw error;
      throw new AppError(
        `Failed to record blockchain execution: ${this.errorMessage(error)}`,
        500
      );
    }
  }

  async getContractEvents(
    treasuryAddress: string,
    fromBlock: number,
    toBlock: number
  ): Promise<TreasuryContractEvent[]> {
    this.validateContractAddress(treasuryAddress, 'treasury');
    if (
      !Number.isSafeInteger(fromBlock) ||
      !Number.isSafeInteger(toBlock) ||
      fromBlock < 0 ||
      toBlock < fromBlock
    ) {
      throw new ValidationError('Invalid contract event block range');
    }

    const eventTopics = SUPPORTED_EVENT_NAMES
      .map((name) => TREASURY_INTERFACE.getEvent(name)?.topicHash)
      .filter((topic): topic is string => topic !== undefined);

    const logs = await this.withRpcRetry(
      () =>
        this.getProvider().getLogs({
          address: treasuryAddress,
          fromBlock,
          toBlock,
          topics: [eventTopics],
        }),
      `Read treasury events for ${treasuryAddress} (${fromBlock}-${toBlock})`
    );

    return logs.map((log): TreasuryContractEvent => {
      const parsed = TREASURY_INTERFACE.parseLog(log);
      if (!parsed) {
        throw new AppError(
          `Unable to decode treasury event log ${log.transactionHash}:${log.index}`,
          502
        );
      }

      const chainMetadata = {
        transactionHash: log.transactionHash,
        blockNumber: log.blockNumber,
        blockHash: log.blockHash,
        logIndex: log.index,
      };
      const proposalId = parsed.args.proposalId.toString();

      switch (parsed.name) {
        case 'ProposalCreated':
          return {
            eventType: 'ProposalCreated',
            proposalId,
            proposalType: Number(parsed.args.proposalType),
            proposedBy: parsed.args.proposedBy,
            recipient: parsed.args.recipient,
            amount: parsed.args.amount.toString(),
            executableAfter: parsed.args.executableAfter.toString(),
            ...chainMetadata,
          };
        case 'ProposalConfirmed':
          return {
            eventType: 'ProposalConfirmed',
            proposalId,
            confirmedBy: parsed.args.confirmedBy,
            totalConfirmations: parsed.args.totalConfirmations.toString(),
            ...chainMetadata,
          };
        case 'ProposalExecuted':
          return {
            eventType: 'ProposalExecuted',
            proposalId,
            executedBy: parsed.args.executedBy,
            recipient: parsed.args.recipient,
            amount: parsed.args.amount.toString(),
            ...chainMetadata,
          };
        case 'ProposalCancelled':
          return {
            eventType: 'ProposalCancelled',
            proposalId,
            cancelledBy: parsed.args.cancelledBy,
            ...chainMetadata,
          };
        default:
          throw new AppError(`Unsupported treasury event ${parsed.name}`, 502);
      }
    });
  }

  async getTransactionReceiptBlock(transactionHash: string): Promise<number | null> {
    if (!ethers.isHexString(transactionHash, 32)) {
      throw new ValidationError('Invalid transaction hash');
    }
    const receipt = await this.withRpcRetry(
      () => this.getProvider().getTransactionReceipt(transactionHash),
      `Read transaction receipt ${transactionHash}`
    );
    return receipt?.blockNumber ?? null;
  }

  async getNetworkInfo(): Promise<{
    chainId: number;
    networkName: string;
    blockNumber: number;
  }> {
    const provider = this.getProvider();
    const [network, blockNumber] = await this.withRpcRetry(
      () => Promise.all([provider.getNetwork(), provider.getBlockNumber()]),
      'Read network information'
    );
    const chainId = Number(network.chainId);

    if (this.configuredChainId !== undefined && chainId !== this.configuredChainId) {
      throw new AppError(
        `Configured chain ID ${this.configuredChainId} does not match connected chain ID ${chainId}`,
        503
      );
    }
    this.configuredChainId ??= chainId;

    return { chainId, networkName: network.name, blockNumber };
  }

  async verifyContractDeployment(contractAddress: string): Promise<boolean> {
    if (!ethers.isAddress(contractAddress)) return false;
    const code = await this.withRpcRetry(
      () => this.getProvider().getCode(contractAddress),
      `Read bytecode for ${contractAddress}`
    );
    return code !== '0x';
  }

  static parseAmount(amount: string | number, decimals = 18): string {
    try {
      if (!Number.isSafeInteger(decimals) || decimals < 0) {
        throw new Error('invalid decimals');
      }
      return ethers.parseUnits(amount.toString(), decimals).toString();
    } catch {
      throw new ValidationError(`Invalid amount or decimal precision: ${amount}`);
    }
  }

  static formatAmount(amountWei: string, decimals = 18): string {
    try {
      if (!Number.isSafeInteger(decimals) || decimals < 0) {
        throw new Error('invalid decimals');
      }
      return ethers.formatUnits(amountWei, decimals);
    } catch {
      throw new ValidationError(`Invalid wei amount or decimal precision: ${amountWei}`);
    }
  }
}

export const treasuryOnchainService = new TreasuryOnchainService();