import {
  computeIntentDigest,
  executionIntentSchema,
  type ExecutionIntent,
} from './executionIntent';
import {
  executionLockService,
  type ExecutionLockHandle,
  type ExecutionLockService,
} from './executionLockService';
import {
  CHAIN_CONFIGS,
  type ChainConfig,
} from '../../../shared/chainRegistry';
import { TOKEN_REGISTRY } from '../../../shared/tokenRegistry';
import {
  evaluateTransferLimits,
  type DaoTreasuryLimits,
  type TransferLimitUsage,
} from '../treasuryValidationService';
import { priceOracle } from '../priceOracle';
import {
  FinancialOperationError,
  FinancialOperationService,
} from '../financialOperationService';
import { sharedIdempotencyManager } from '../sharedIdempotencyManager';
import {
  AuditEventType,
  logConsolidatedAuditEvent,
} from '../auditConsolidated';
import {
  resolveCexCredential,
  resolveDaoPolicyContext,
  resolvePersonalWalletOwner,
} from './policyContextResolvers';

export class ExecutionPolicyError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code: string,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'ExecutionPolicyError';
  }
}

export interface OracleQuote {
  priceUsd: number;
  updatedAt?: Date | number;
}

export interface MandateUsage {
  dailySpentUSD: number;
}

export interface DaoPolicyContext {
  isFrozen: boolean;
  isWhitelistedRecipient: boolean;
  proposalApproved: boolean;
  limits: DaoTreasuryLimits;
  usage: TransferLimitUsage;
}

export interface CexCredentialContext {
  id: string;
  userId: string;
  exchange: string;
  isActive: boolean;
  canTrade: boolean;
  canWithdraw: boolean;
  environment: 'sandbox' | 'production';
}

export interface ExecutionPolicyDependencies {
  getOraclePrice: (symbolOrAddress: string) => Promise<OracleQuote | null>;
  verifyPersonalWalletOwner: (
    userId: string,
    walletId: string,
    address: string
  ) => Promise<boolean>;
  getCexCredential: (
    credentialId: string,
    userId: string
  ) => Promise<CexCredentialContext | null>;
  getDaoPolicyContext: (
    daoId: string,
    proposalId: string,
    recipientAddress: string
  ) => Promise<DaoPolicyContext | null>;
  getMandateUsage: (mandateId: string) => Promise<MandateUsage>;
  lockService: Pick<ExecutionLockService, 'acquireLock'>;
  idempotency: Pick<typeof sharedIdempotencyManager, 'startProcessing' | 'recordResult' | 'getResult'>;
  financialOps: Pick<FinancialOperationService, 'createOperation' | 'transitionOperation'>;
  auditLog: (entry: {
    actorId: string;
    actionType: AuditEventType;
    targetType: string;
    targetId: string;
    metadata?: Record<string, unknown>;
  }) => Promise<void>;
  maxOracleAgeMs?: number;
  maxPersonalSingleTxUSD?: number;
  now?: () => Date;
}

export interface AuthorizedExecutionContext {
  intent: ExecutionIntent;
  intentDigest: string;
  financialOperationId: string;
  notionalUSD: number;
  lockHandle: ExecutionLockHandle;
  policySnapshot: Record<string, unknown>;
}

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

function findChainById(chainId: number): ChainConfig | undefined {
  return Object.values(CHAIN_CONFIGS).find((c) => c.chainId === chainId);
}

function isSupportedToken(token: string): boolean {
  if (TOKEN_REGISTRY[token]) return true;
  const upper = token.toUpperCase();
  if (TOKEN_REGISTRY[upper]) return true;
  if (Object.keys(TOKEN_REGISTRY).some((k) => k.toUpperCase() === upper)) return true;
  if (/^0x[a-fA-F0-9]{40}$/.test(token) && token.toLowerCase() !== ZERO_ADDRESS) {
    return true;
  }
  return false;
}

function mapDomainToOperationType(
  domain: ExecutionIntent['domain']
): 'deposit' | 'withdrawal' | 'transfer' | 'dao_contribution' | 'disbursement' {
  switch (domain) {
    case 'dex_swap':
    case 'cex_order':
    case 'strategy_rebalance':
    case 'bridge_transfer':
      return 'transfer';
    case 'staking':
      return 'deposit';
  }
}

export class ExecutionPolicyService {
  private readonly deps: ExecutionPolicyDependencies;
  private readonly maxOracleAgeMs: number;
  private readonly maxPersonalSingleTxUSD: number;

  constructor(deps?: Partial<ExecutionPolicyDependencies>) {
    const defaultFinOps = new FinancialOperationService();
    this.maxOracleAgeMs = deps?.maxOracleAgeMs ?? 5 * 60 * 1000;
    this.maxPersonalSingleTxUSD = deps?.maxPersonalSingleTxUSD ?? 100_000;

    this.deps = {
      getOraclePrice:
        deps?.getOraclePrice ??
        (async (symbol) => {
          const price = await priceOracle.getPrice(symbol);
          if (!price || !Number.isFinite(price.priceUsd) || price.priceUsd <= 0) {
            return null;
          }
          return {
            priceUsd: price.priceUsd,
            updatedAt: (price as any).updatedAt ?? (price as any).timestamp,
          };
        }),
      verifyPersonalWalletOwner:
        deps?.verifyPersonalWalletOwner ?? resolvePersonalWalletOwner,
      getCexCredential:
        deps?.getCexCredential ?? resolveCexCredential,
      getDaoPolicyContext:
        deps?.getDaoPolicyContext ?? resolveDaoPolicyContext,
      getMandateUsage: deps?.getMandateUsage ?? (async () => ({ dailySpentUSD: 0 })),
      lockService: deps?.lockService ?? executionLockService,
      idempotency: deps?.idempotency ?? sharedIdempotencyManager,
      financialOps: deps?.financialOps ?? defaultFinOps,
      auditLog:
        deps?.auditLog ??
        (async (entry) => {
          await logConsolidatedAuditEvent({
            actorId: entry.actorId,
            actionType: entry.actionType,
            targetType: entry.targetType,
            targetId: entry.targetId,
            metadata: entry.metadata,
          });
        }),
      now: deps?.now ?? (() => new Date()),
    };
  }

  /**
   * Evaluate all 7 policy stages, acquire distributed execution lock + atomic
   * idempotency lock, and record an `authorized` financial_operation.
   *
   * Fails closed on any missing/stale dependency or policy mismatch.
   */
  async authorizeAndPrepare(rawIntent: unknown): Promise<AuthorizedExecutionContext> {
    const parsed = executionIntentSchema.safeParse(rawIntent);
    if (!parsed.success) {
      throw new ExecutionPolicyError(
        'Invalid ExecutionIntent payload',
        400,
        'INVALID_EXECUTION_INTENT',
        { issues: parsed.error.issues }
      );
    }

    const intent = parsed.data;
    const now = this.deps.now!();
    const intentDigest = computeIntentDigest(intent);

    if (intent.intentDigest && intent.intentDigest !== intentDigest) {
      throw new ExecutionPolicyError(
        'ExecutionIntent digest mismatch',
        400,
        'INTENT_DIGEST_MISMATCH'
      );
    }

    try {
      // Stage 1: Principal & Session validation
      const actorId = intent.initiator.userId ?? intent.initiator.delegatedByUserId;
      if (!actorId) {
        throw new ExecutionPolicyError(
          'Authenticated user or delegating principal required',
          401,
          'PRINCIPAL_REQUIRED'
        );
      }

      if (
        intent.scope.type === 'personal_wallet' &&
        intent.authorization.mode === 'individual_approval' &&
        !intent.initiator.walletSessionId &&
        !intent.authorization.clientSignature
      ) {
        throw new ExecutionPolicyError(
          'Personal EOA execution requires verified wallet session or client signature',
          401,
          'WALLET_AUTHORIZATION_REQUIRED'
        );
      }

      // Stage 2: Tenancy & Recipient Lock + Stage 4: Registry & Venue Allowlist
      await this.verifyCustodyScopeAndRecipient(intent, actorId);
      this.verifyRegistriesAndQuote(intent, now);

      // Stage 5: Oracle Integrity (fail-closed)
      const oracle = await this.deps.getOraclePrice(intent.params.tokenIn);
      if (!oracle || !Number.isFinite(oracle.priceUsd) || oracle.priceUsd <= 0) {
        throw new ExecutionPolicyError(
          `Fail-closed: oracle price unavailable for ${intent.params.tokenIn}`,
          503,
          'ORACLE_UNAVAILABLE'
        );
      }

      if (oracle.updatedAt !== undefined) {
        const updatedMs =
          oracle.updatedAt instanceof Date ? oracle.updatedAt.getTime() : oracle.updatedAt;
        if (now.getTime() - updatedMs > this.maxOracleAgeMs) {
          throw new ExecutionPolicyError(
            `Fail-closed: stale oracle price for ${intent.params.tokenIn}`,
            503,
            'ORACLE_STALE'
          );
        }
      }

      const amountInNum = Number(intent.params.amountIn);
      const notionalUSD = amountInNum * oracle.priceUsd;
      if (!Number.isFinite(notionalUSD) || notionalUSD <= 0) {
        throw new ExecutionPolicyError('Invalid notional USD value', 400, 'INVALID_NOTIONAL');
      }

      // Stage 3 & Stage 6 & Stage 7: Authorization Mode (Mandate vs Individual Approval) + Limits + Governance
      await this.verifyAuthorizationAndLimits(intent, intentDigest, actorId, notionalUSD, now);

      // Acquire atomic idempotency lock before creating financial operation
      const idempotencyKey = `${intent.domain}:${intent.idempotencyKey}`;
      const acquiredIdempotency = await this.deps.idempotency.startProcessing(idempotencyKey);
      if (!acquiredIdempotency) {
        const existing = await this.deps.idempotency.getResult(idempotencyKey);
        if (existing === 'pending') {
          throw new ExecutionPolicyError(
            'Duplicate execution currently in progress',
            409,
            'IDEMPOTENCY_IN_FLIGHT'
          );
        }
        throw new ExecutionPolicyError(
          'Idempotency key already used',
          409,
          'IDEMPOTENCY_REPLAY',
          { cached: existing }
        );
      }

      const lockResource = this.buildLockResourceKey(intent);
      const lockHandle = await this.deps.lockService.acquireLock(lockResource);

      const policySnapshot: Record<string, unknown> = {
        intentId: intent.id,
        intentDigest,
        domain: intent.domain,
        scopeType: intent.scope.type,
        authorizationMode: intent.authorization.mode,
        intentScope: intent.scope,
        intentParams: intent.params,
        notionalUSD,
        oraclePriceUsd: oracle.priceUsd,
        evaluatedAt: now.toISOString(),
      };

      try {
        const operation = await this.deps.financialOps.createOperation({
          operationType: mapDomainToOperationType(intent.domain),
          sourceDomain: intent.scope.type,
          destinationDomain: intent.domain,
          asset: intent.params.tokenIn,
          amount: intent.params.amountIn,
          idempotencyKey,
          actor: actorId,
        });

        await this.deps.financialOps.transitionOperation(operation.id, 'authorized', {
          actor: actorId,
          details: policySnapshot,
        });

        await this.deps.auditLog({
          actorId,
          actionType: AuditEventType.TRANSFER_INITIATED,
          targetType: 'financial_operation',
          targetId: operation.id,
          metadata: policySnapshot,
        });

        return {
          intent,
          intentDigest,
          financialOperationId: operation.id,
          notionalUSD,
          lockHandle,
          policySnapshot,
        };
      } catch (err) {
        await lockHandle.release();
        if (err instanceof FinancialOperationError && err.code === 'IDEMPOTENCY_CONFLICT') {
          throw new ExecutionPolicyError(err.message, 409, 'IDEMPOTENCY_CONFLICT');
        }
        throw err;
      }
    } catch (error) {
      if (error instanceof ExecutionPolicyError) {
        await this.deps.auditLog({
          actorId: intent.initiator.userId ?? 'anonymous',
          actionType: AuditEventType.UNAUTHORIZED_ACCESS,
          targetType: 'execution_intent',
          targetId: intent.id,
          metadata: {
            code: error.code,
            reason: error.message,
            domain: intent.domain,
            scopeType: intent.scope.type,
          },
        });
      }
      throw error;
    }
  }

  private async verifyCustodyScopeAndRecipient(
    intent: ExecutionIntent,
    actorId: string
  ): Promise<void> {
    const recipient = intent.params.recipientAddress.toLowerCase();

    switch (intent.scope.type) {
      case 'personal_wallet': {
        if (intent.scope.userId !== actorId) {
          throw new ExecutionPolicyError(
            'Caller does not own target personal wallet scope',
            403,
            'FORBIDDEN_WALLET_SCOPE'
          );
        }
        const ownsWallet = await this.deps.verifyPersonalWalletOwner(
          intent.scope.userId,
          intent.scope.walletId,
          intent.scope.address
        );
        if (!ownsWallet) {
          throw new ExecutionPolicyError(
            'Verified active personal wallet not found',
            403,
            'WALLET_OWNERSHIP_FAILED'
          );
        }
        if (
          intent.domain === 'dex_swap' &&
          recipient !== intent.scope.address.toLowerCase()
        ) {
          throw new ExecutionPolicyError(
            'DEX swap recipientAddress must match verified owner wallet address',
            403,
            'RECIPIENT_LOCK_VIOLATION'
          );
        }
        break;
      }

      case 'personal_session_vault': {
        if (intent.scope.userId !== actorId) {
          throw new ExecutionPolicyError(
            'Caller does not own target session vault',
            403,
            'FORBIDDEN_VAULT_SCOPE'
          );
        }
        if (recipient !== intent.scope.vaultAddress.toLowerCase()) {
          throw new ExecutionPolicyError(
            'Session vault output recipient must stay inside the vault',
            403,
            'RECIPIENT_LOCK_VIOLATION'
          );
        }
        break;
      }

      case 'personal_cex': {
        if (intent.scope.userId !== actorId) {
          throw new ExecutionPolicyError(
            'Caller does not own target CEX credential scope',
            403,
            'FORBIDDEN_CEX_SCOPE'
          );
        }
        const cred = await this.deps.getCexCredential(
          intent.scope.credentialId,
          intent.scope.userId
        );
        if (!cred || !cred.isActive || !cred.canTrade) {
          throw new ExecutionPolicyError(
            'Active trade-enabled CEX credential required',
            403,
            'CEX_CREDENTIAL_INVALID'
          );
        }
        if (cred.canWithdraw) {
          throw new ExecutionPolicyError(
            'CEX credential with withdrawal permissions enabled is rejected by custody policy',
            403,
            'CEX_WITHDRAWAL_KEY_FORBIDDEN'
          );
        }
        const expectedEnv = process.env.NODE_ENV === 'production' ? 'production' : cred.environment;
        if (cred.environment !== expectedEnv) {
          throw new ExecutionPolicyError(
            'CEX credential environment mismatch',
            403,
            'CEX_ENVIRONMENT_MISMATCH'
          );
        }
        if (recipient !== intent.scope.credentialId.toLowerCase() && recipient !== 'cex_subaccount') {
          throw new ExecutionPolicyError(
            'CEX order recipient must remain scoped to the CEX subaccount',
            403,
            'RECIPIENT_LOCK_VIOLATION'
          );
        }
        break;
      }

      case 'dao_treasury': {
        const daoCtx = await this.deps.getDaoPolicyContext(
          intent.scope.daoId,
          intent.scope.proposalId,
          intent.params.recipientAddress
        );
        if (!daoCtx) {
          throw new ExecutionPolicyError(
            'DAO treasury policy context not found',
            404,
            'DAO_CONTEXT_NOT_FOUND'
          );
        }
        if (daoCtx.isFrozen) {
          throw new ExecutionPolicyError(
            'DAO treasury is frozen',
            403,
            'DAO_TREASURY_FROZEN'
          );
        }
        const isMultisigSelf = recipient === intent.scope.multisigAddress.toLowerCase();
        if (!isMultisigSelf && !daoCtx.isWhitelistedRecipient) {
          throw new ExecutionPolicyError(
            'Recipient is neither DAO multisig nor an approved treasury whitelist entry',
            403,
            'RECIPIENT_NOT_WHITELISTED'
          );
        }
        if (!daoCtx.proposalApproved) {
          throw new ExecutionPolicyError(
            'DAO treasury execution requires approved governance/multisig proposal',
            403,
            'DAO_PROPOSAL_NOT_APPROVED'
          );
        }
        break;
      }
    }
  }

  private verifyRegistriesAndQuote(intent: ExecutionIntent, now: Date): void {
    const maxSlippageBps = intent.scope.type === 'dao_treasury' ? 50 : 100;
    if (intent.params.slippageBps > maxSlippageBps) {
      throw new ExecutionPolicyError(
        `Slippage ${intent.params.slippageBps} bps exceeds policy ceiling ${maxSlippageBps} bps`,
        400,
        'SLIPPAGE_LIMIT_EXCEEDED'
      );
    }

    if (intent.params.quoteExpiresAt && intent.params.quoteExpiresAt <= now) {
      throw new ExecutionPolicyError('Execution quote has expired', 400, 'QUOTE_EXPIRED');
    }

    if (intent.domain !== 'cex_order') {
      if (!isSupportedToken(intent.params.tokenIn)) {
        throw new ExecutionPolicyError(
          `Unsupported or placeholder token: ${intent.params.tokenIn}`,
          400,
          'UNSUPPORTED_TOKEN'
        );
      }

      const chainId = intent.params.chainId ?? ('chainId' in intent.scope ? intent.scope.chainId : undefined);
      if (!chainId || !findChainById(chainId)) {
        throw new ExecutionPolicyError(
          `Unsupported chainId: ${chainId ?? 'missing'}`,
          400,
          'UNSUPPORTED_CHAIN'
        );
      }

      if (intent.domain === 'bridge_transfer') {
        if (!intent.params.destChainId || !findChainById(intent.params.destChainId)) {
          throw new ExecutionPolicyError(
            'Unsupported bridge destination chainId',
            400,
            'UNSUPPORTED_DEST_CHAIN'
          );
        }
        if (intent.params.destChainId === chainId) {
          throw new ExecutionPolicyError(
            'Bridge source and destination chainId must differ',
            400,
            'INVALID_BRIDGE_ROUTE'
          );
        }
      }
    }
  }

  private async verifyAuthorizationAndLimits(
    intent: ExecutionIntent,
    intentDigest: string,
    actorId: string,
    notionalUSD: number,
    now: Date
  ): Promise<void> {
    if (intent.authorization.mode === 'individual_approval') {
      if (intent.authorization.intentDigest !== intentDigest) {
        throw new ExecutionPolicyError(
          'Individual transaction approval digest does not match ExecutionIntent',
          403,
          'APPROVAL_DIGEST_MISMATCH'
        );
      }
      if (
        intent.scope.type !== 'dao_treasury' &&
        intent.authorization.approvedByUserId !== actorId
      ) {
        throw new ExecutionPolicyError(
          'Individual approval user mismatch',
          403,
          'APPROVAL_USER_MISMATCH'
        );
      }
      if (
        intent.scope.type !== 'dao_treasury' &&
        notionalUSD > this.maxPersonalSingleTxUSD
      ) {
        throw new ExecutionPolicyError(
          `Transaction notional $${notionalUSD.toFixed(2)} exceeds personal ceiling`,
          403,
          'SINGLE_TX_LIMIT_EXCEEDED'
        );
      }
    } else {
      // Mandate delegation: grants bounded authority, NOT unlimited spending
      if (intent.scope.type === 'personal_wallet') {
        throw new ExecutionPolicyError(
          'Unattended mandate delegation is forbidden on raw personal EOA wallets',
          403,
          'MANDATE_FORBIDDEN_ON_EOA'
        );
      }

      if (intent.authorization.revokedAt !== null) {
        throw new ExecutionPolicyError('Execution mandate has been revoked', 403, 'MANDATE_REVOKED');
      }
      if (intent.authorization.expiresAt <= now) {
        throw new ExecutionPolicyError('Execution mandate has expired', 403, 'MANDATE_EXPIRED');
      }

      const allowedAssets = new Set(intent.authorization.allowedAssets.map((a) => a.toUpperCase()));
      if (!allowedAssets.has(intent.params.tokenIn.toUpperCase())) {
        throw new ExecutionPolicyError(
          `Asset ${intent.params.tokenIn} is not permitted by mandate`,
          403,
          'MANDATE_ASSET_FORBIDDEN'
        );
      }
      if (intent.params.tokenOut && !allowedAssets.has(intent.params.tokenOut.toUpperCase())) {
        throw new ExecutionPolicyError(
          `Output asset ${intent.params.tokenOut} is not permitted by mandate`,
          403,
          'MANDATE_ASSET_FORBIDDEN'
        );
      }

      const venue = (
        intent.params.exchange ??
        (intent.params.chainId ? String(intent.params.chainId) : '')
      ).toLowerCase();
      const allowedVenues = new Set(intent.authorization.allowedVenues.map((v) => v.toLowerCase()));
      if (!venue || !allowedVenues.has(venue)) {
        throw new ExecutionPolicyError(
          `Venue "${venue}" is not permitted by mandate`,
          403,
          'MANDATE_VENUE_FORBIDDEN'
        );
      }

      const maxSingle = Number(intent.authorization.maxSingleTradeUSD);
      if (notionalUSD > maxSingle) {
        throw new ExecutionPolicyError(
          `Trade notional $${notionalUSD.toFixed(2)} exceeds mandate single-trade cap $${maxSingle.toFixed(2)}`,
          403,
          'MANDATE_SINGLE_TRADE_EXCEEDED'
        );
      }

      const usage = await this.deps.getMandateUsage(intent.authorization.mandateId);
      const dailyCap = Number(intent.authorization.dailyNotionalCapUSD);
      if (usage.dailySpentUSD + notionalUSD > dailyCap) {
        throw new ExecutionPolicyError(
          `Trade notional exceeds mandate daily cap $${dailyCap.toFixed(2)}`,
          403,
          'MANDATE_DAILY_CAP_EXCEEDED'
        );
      }
    }

    if (intent.scope.type === 'dao_treasury') {
      const daoCtx = await this.deps.getDaoPolicyContext(
        intent.scope.daoId,
        intent.scope.proposalId,
        intent.params.recipientAddress
      );
      if (!daoCtx) {
        throw new ExecutionPolicyError('DAO policy context not found', 404, 'DAO_CONTEXT_NOT_FOUND');
      }
      const limitCheck = evaluateTransferLimits(notionalUSD, daoCtx.limits, daoCtx.usage);
      if (!limitCheck.valid) {
        throw new ExecutionPolicyError(
          limitCheck.reason ?? 'DAO treasury limit exceeded',
          403,
          'DAO_LIMIT_EXCEEDED'
        );
      }
    }
  }

  private buildLockResourceKey(intent: ExecutionIntent): string {
    switch (intent.scope.type) {
      case 'personal_cex':
        return `cex:${intent.scope.credentialId}:${intent.params.tokenIn}`;
      case 'personal_wallet':
        return `chain:${intent.scope.chainId}:${intent.scope.address.toLowerCase()}`;
      case 'personal_session_vault':
        return `vault:${intent.scope.chainId}:${intent.scope.vaultAddress.toLowerCase()}`;
      case 'dao_treasury':
        return `dao:${intent.scope.daoId}:${intent.scope.proposalId}`;
    }
  }
}

export const executionPolicyService = new ExecutionPolicyService();
