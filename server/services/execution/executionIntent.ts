import crypto from 'crypto';
import { z } from 'zod';

export type ExecutionDomain =
  | 'dex_swap'
  | 'cex_order'
  | 'bridge_transfer'
  | 'staking'
  | 'strategy_rebalance';

export const executionPrincipalSchema = z.object({
  principalType: z.enum(['user', 'dao_signer', 'agent', 'system_worker']),
  userId: z.string().min(1).nullable(),
  agentId: z.enum(['nuru', 'morio', 'kwetu', 'trading_bot']).optional(),
  delegatedByUserId: z.string().min(1).optional(),
  daoId: z.string().min(1).optional(),
  daoRole: z
    .enum(['owner', 'admin', 'manager', 'rebalancer', 'elder', 'secretary', 'member'])
    .optional(),
  globalRoles: z.array(z.string()).default([]),
  authMethod: z.enum(['jwt_bearer', 'cookie_csrf', 'internal_hmac']),
  walletSessionId: z.string().min(1).optional(),
  stepUp2FAVerifiedAt: z.coerce.date().optional(),
});

export type ExecutionPrincipal = z.infer<typeof executionPrincipalSchema>;

export const custodyScopeSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('personal_wallet'),
    userId: z.string().min(1),
    walletId: z.string().min(1),
    address: z.string().regex(/^0x[a-fA-F0-9]{40}$/),
    chainId: z.number().int().positive(),
  }),
  z.object({
    type: z.literal('personal_session_vault'),
    userId: z.string().min(1),
    vaultAddress: z.string().regex(/^0x[a-fA-F0-9]{40}$/),
    sessionKeyId: z.string().min(1),
    chainId: z.number().int().positive(),
  }),
  z.object({
    type: z.literal('personal_cex'),
    userId: z.string().min(1),
    credentialId: z.string().min(1),
    exchange: z.string().min(1),
  }),
  z.object({
    type: z.literal('dao_treasury'),
    daoId: z.string().min(1),
    multisigAddress: z.string().regex(/^0x[a-fA-F0-9]{40}$/),
    chainId: z.number().int().positive(),
    proposalId: z.string().min(1),
  }),
]);

export type CustodyScope = z.infer<typeof custodyScopeSchema>;

export const authorizationArtifactSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('individual_approval'),
    approvalId: z.string().min(1),
    approvedByUserId: z.string().min(1),
    intentDigest: z.string().length(64),
    walletSessionId: z.string().min(1).optional(),
    clientSignature: z.string().min(1).optional(),
    daoProposalId: z.string().min(1).optional(),
  }),
  z.object({
    mode: z.literal('mandate_delegation'),
    mandateId: z.string().min(1),
    grantedByUserId: z.string().min(1),
    allowedAssets: z.array(z.string().min(1)).min(1),
    allowedVenues: z.array(z.string().min(1)).min(1),
    maxSingleTradeUSD: z.string().regex(/^(?:0|[1-9]\d*)(?:\.\d+)?$/),
    dailyNotionalCapUSD: z.string().regex(/^(?:0|[1-9]\d*)(?:\.\d+)?$/),
    expiresAt: z.coerce.date(),
    revokedAt: z.coerce.date().nullable(),
  }),
]);

export type AuthorizationArtifact = z.infer<typeof authorizationArtifactSchema>;

export const executionParamsSchema = z.object({
  chainId: z.number().int().positive().optional(),
  destChainId: z.number().int().positive().optional(),
  exchange: z.string().min(1).optional(),
  tokenIn: z.string().min(1),
  tokenOut: z.string().min(1).optional(),
  amountIn: z
    .string()
    .regex(/^(?:0|[1-9]\d*)(?:\.\d+)?$/, 'amountIn must be a positive decimal string')
    .refine((v) => Number(v) > 0, 'amountIn must be greater than zero'),
  minAmountOut: z
    .string()
    .regex(/^(?:0|[1-9]\d*)(?:\.\d+)?$/)
    .optional(),
  price: z
    .string()
    .regex(/^(?:0|[1-9]\d*)(?:\.\d+)?$/)
    .optional(),
  orderType: z
    .enum(['market', 'limit', 'stop_loss', 'take_profit', 'trailing_stop'])
    .optional(),
  side: z.enum(['buy', 'sell']).optional(),
  recipientAddress: z.string().min(1),
  slippageBps: z.number().int().min(0).max(1000).default(50),
  quoteId: z.string().min(1).optional(),
  quoteExpiresAt: z.coerce.date().optional(),
  deadlineUnix: z.number().int().positive().optional(),
});

export const executionIntentSchema = z.object({
  id: z.string().uuid(),
  idempotencyKey: z.string().min(8).max(255),
  domain: z.enum([
    'dex_swap',
    'cex_order',
    'bridge_transfer',
    'staking',
    'strategy_rebalance',
  ]),
  scope: custodyScopeSchema,
  authorization: authorizationArtifactSchema,
  initiator: executionPrincipalSchema,
  params: executionParamsSchema,
  intentDigest: z.string().length(64).optional(),
});

export type ExecutionIntent = z.infer<typeof executionIntentSchema>;

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeysDeep);
  }
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) {
        out[key] = sortKeysDeep(v);
      }
    }
    return out;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  return value;
}

/**
 * Compute deterministic SHA-256 digest over domain, custody scope, and execution params.
 * Any mutation to asset, amount, recipient, chain/exchange, or slippage produces a new digest.
 */
export function computeIntentDigest(intent: Pick<ExecutionIntent, 'domain' | 'scope' | 'params'>): string {
  const canonical = JSON.stringify(
    sortKeysDeep({
      domain: intent.domain,
      scope: intent.scope,
      params: intent.params,
    })
  );
  return crypto.createHash('sha256').update(canonical).digest('hex');
}
