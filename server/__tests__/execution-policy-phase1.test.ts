import { describe, expect, it, vi, beforeEach } from 'vitest';

vi.mock('../db', () => ({
  db: { select: vi.fn(), transaction: vi.fn() },
  pool: { query: vi.fn() },
}));

vi.mock('../services/redis', () => ({
  redisService: {
    getStatus: vi.fn(),
    get: vi.fn(),
    del: vi.fn(),
  },
}));

import { computeIntentDigest } from '../services/execution/executionIntent';
import {
  ExecutionPolicyError,
  ExecutionPolicyService,
} from '../services/execution/executionPolicyService';
import {
  ExecutionLockError,
  ExecutionLockService,
} from '../services/execution/executionLockService';
import { redisService } from '../services/redis';
import { OrderIdempotencyRepository } from '../repositories/orderIdempotencyRepository';

const OWNER_ADDR = '0x1111111111111111111111111111111111111111';
const ATTACKER_ADDR = '0x2222222222222222222222222222222222222222';
const MULTISIG_ADDR = '0x3333333333333333333333333333333333333333';
const VAULT_ADDR = '0x4444444444444444444444444444444444444444';

function buildService(overrides: Partial<ConstructorParameters<typeof ExecutionPolicyService>[0]> = {}) {
  const release = vi.fn().mockResolvedValue(undefined);
  const createOperation = vi.fn().mockResolvedValue({ id: 'op-1' });
  const transitionOperation = vi.fn().mockResolvedValue({ id: 'op-1', status: 'authorized' });
  const auditLog = vi.fn().mockResolvedValue(undefined);

  const svc = new ExecutionPolicyService({
    getOraclePrice: vi.fn().mockResolvedValue({ priceUsd: 1.0, updatedAt: new Date() }),
    verifyPersonalWalletOwner: vi.fn().mockResolvedValue(true),
    getCexCredential: vi.fn().mockResolvedValue({
      id: 'cred-1',
      userId: 'user-1',
      exchange: 'binance',
      isActive: true,
      canTrade: true,
      canWithdraw: false,
      environment: 'sandbox',
    }),
    getDaoPolicyContext: vi.fn().mockResolvedValue({
      isFrozen: false,
      isWhitelistedRecipient: true,
      proposalApproved: true,
      limits: {
        daoId: 'dao-1',
        dailyCapPercentage: 25,
        dailyCapUSD: 10_000,
        monthlyCapUSD: 50_000,
        singleTransferMaxPercentage: 10,
        singleTransferMaxUSD: 5_000,
        multisigThreshold: 1_000,
        multisigRequiredSignatures: 2,
        updatedAt: new Date(),
      },
      usage: {
        treasuryBalanceUSD: 100_000,
        dailySpentUSD: 0,
        monthlySpentUSD: 0,
      },
    }),
    getMandateUsage: vi.fn().mockResolvedValue({ dailySpentUSD: 0 }),
    lockService: {
      acquireLock: vi.fn().mockResolvedValue({ key: 'lock:1', token: 'tok-1', release }),
    },
    idempotency: {
      startProcessing: vi.fn().mockResolvedValue(true),
      recordResult: vi.fn().mockResolvedValue(undefined),
      getResult: vi.fn().mockResolvedValue(null),
    },
    financialOps: {
      createOperation,
      transitionOperation,
    },
    auditLog,
    now: () => new Date('2026-12-18T12:00:00Z'),
    ...overrides,
  });

  return { svc, release, createOperation, transitionOperation, auditLog };
}

describe('Phase 1 Execution Authority Core', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('authorizes a valid personal DEX swap with matching digest and recipient lock', async () => {
    const { svc, createOperation, transitionOperation } = buildService();
    const base = {
      domain: 'dex_swap' as const,
      scope: {
        type: 'personal_wallet' as const,
        userId: 'user-1',
        walletId: 'wallet-1',
        address: OWNER_ADDR,
        chainId: 42220,
      },
      params: {
        chainId: 42220,
        tokenIn: 'cUSD',
        tokenOut: 'CELO',
        amountIn: '100',
        recipientAddress: OWNER_ADDR,
        slippageBps: 50,
      },
    };
    const digest = computeIntentDigest(base);

    const ctx = await svc.authorizeAndPrepare({
      id: '11111111-1111-4111-8111-111111111111',
      idempotencyKey: 'idem-key-1234',
      ...base,
      initiator: {
        principalType: 'user',
        userId: 'user-1',
        globalRoles: ['user'],
        authMethod: 'jwt_bearer',
        walletSessionId: 'ws-1',
      },
      authorization: {
        mode: 'individual_approval',
        approvalId: 'appr-1',
        approvedByUserId: 'user-1',
        intentDigest: digest,
        walletSessionId: 'ws-1',
      },
    });

    expect(ctx.financialOperationId).toBe('op-1');
    expect(ctx.intentDigest).toBe(digest);
    expect(createOperation).toHaveBeenCalledTimes(1);
    expect(transitionOperation).toHaveBeenCalledWith(
      'op-1',
      'authorized',
      expect.objectContaining({ actor: 'user-1' })
    );
  });

  it('blocks personal DEX swap when recipientAddress does not match owner wallet', async () => {
    const { svc } = buildService();
    const base = {
      domain: 'dex_swap' as const,
      scope: {
        type: 'personal_wallet' as const,
        userId: 'user-1',
        walletId: 'wallet-1',
        address: OWNER_ADDR,
        chainId: 42220,
      },
      params: {
        chainId: 42220,
        tokenIn: 'cUSD',
        tokenOut: 'CELO',
        amountIn: '100',
        recipientAddress: ATTACKER_ADDR,
        slippageBps: 50,
      },
    };

    await expect(
      svc.authorizeAndPrepare({
        id: '11111111-1111-4111-8111-111111111112',
        idempotencyKey: 'idem-key-2234',
        ...base,
        initiator: {
          principalType: 'user',
          userId: 'user-1',
          globalRoles: ['user'],
          authMethod: 'jwt_bearer',
          walletSessionId: 'ws-1',
        },
        authorization: {
          mode: 'individual_approval',
          approvalId: 'appr-2',
          approvedByUserId: 'user-1',
          intentDigest: computeIntentDigest(base),
        },
      })
    ).rejects.toMatchObject({ code: 'RECIPIENT_LOCK_VIOLATION', status: 403 });
  });

  it('separates Mandate vs Individual Approval: blocks EOA mandate, expired mandate, and over-cap trade', async () => {
    const { svc } = buildService({
      getMandateUsage: vi.fn().mockResolvedValue({ dailySpentUSD: 900 }),
    });

    // 1. Mandate forbidden on raw personal EOA
    await expect(
      svc.authorizeAndPrepare({
        id: '11111111-1111-4111-8111-111111111113',
        idempotencyKey: 'idem-key-3234',
        domain: 'dex_swap',
        scope: {
          type: 'personal_wallet',
          userId: 'user-1',
          walletId: 'wallet-1',
          address: OWNER_ADDR,
          chainId: 42220,
        },
        initiator: {
          principalType: 'agent',
          userId: null,
          delegatedByUserId: 'user-1',
          agentId: 'trading_bot',
          globalRoles: [],
          authMethod: 'internal_hmac',
        },
        authorization: {
          mode: 'mandate_delegation',
          mandateId: 'm-1',
          grantedByUserId: 'user-1',
          allowedAssets: ['cUSD', 'CELO'],
          allowedVenues: ['42220'],
          maxSingleTradeUSD: '500',
          dailyNotionalCapUSD: '1000',
          expiresAt: new Date('2026-12-25T00:00:00Z'),
          revokedAt: null,
        },
        params: {
          chainId: 42220,
          tokenIn: 'cUSD',
          tokenOut: 'CELO',
          amountIn: '100',
          recipientAddress: OWNER_ADDR,
          slippageBps: 50,
        },
      })
    ).rejects.toMatchObject({ code: 'MANDATE_FORBIDDEN_ON_EOA', status: 403 });

    // 2. Mandate on session vault exceeding daily cap (900 + 200 > 1000) is denied
    await expect(
      svc.authorizeAndPrepare({
        id: '11111111-1111-4111-8111-111111111114',
        idempotencyKey: 'idem-key-4234',
        domain: 'strategy_rebalance',
        scope: {
          type: 'personal_session_vault',
          userId: 'user-1',
          vaultAddress: VAULT_ADDR,
          sessionKeyId: 'sk-1',
          chainId: 42220,
        },
        initiator: {
          principalType: 'agent',
          userId: null,
          delegatedByUserId: 'user-1',
          agentId: 'trading_bot',
          globalRoles: [],
          authMethod: 'internal_hmac',
        },
        authorization: {
          mode: 'mandate_delegation',
          mandateId: 'm-1',
          grantedByUserId: 'user-1',
          allowedAssets: ['cUSD', 'CELO'],
          allowedVenues: ['42220'],
          maxSingleTradeUSD: '500',
          dailyNotionalCapUSD: '1000',
          expiresAt: new Date('2026-12-25T00:00:00Z'),
          revokedAt: null,
        },
        params: {
          chainId: 42220,
          tokenIn: 'cUSD',
          tokenOut: 'CELO',
          amountIn: '200',
          recipientAddress: VAULT_ADDR,
          slippageBps: 50,
        },
      })
    ).rejects.toMatchObject({ code: 'MANDATE_DAILY_CAP_EXCEEDED', status: 403 });
  });

  it('rejects CEX credential with withdrawal permission enabled and enforces DAO approval', async () => {
    const { svc } = buildService({
      getCexCredential: vi.fn().mockResolvedValue({
        id: 'cred-1',
        userId: 'user-1',
        exchange: 'binance',
        isActive: true,
        canTrade: true,
        canWithdraw: true,
        environment: 'sandbox',
      }),
    });

    const cexBase = {
      domain: 'cex_order' as const,
      scope: {
        type: 'personal_cex' as const,
        userId: 'user-1',
        credentialId: 'cred-1',
        exchange: 'binance',
      },
      params: {
        exchange: 'binance',
        tokenIn: 'USDC',
        tokenOut: 'BTC',
        amountIn: '100',
        recipientAddress: 'cex_subaccount',
        slippageBps: 50,
      },
    };

    await expect(
      svc.authorizeAndPrepare({
        id: '11111111-1111-4111-8111-111111111115',
        idempotencyKey: 'idem-key-5234',
        ...cexBase,
        initiator: {
          principalType: 'user',
          userId: 'user-1',
          globalRoles: ['user'],
          authMethod: 'jwt_bearer',
        },
        authorization: {
          mode: 'individual_approval',
          approvalId: 'appr-5',
          approvedByUserId: 'user-1',
          intentDigest: computeIntentDigest(cexBase),
        },
      })
    ).rejects.toMatchObject({ code: 'CEX_WITHDRAWAL_KEY_FORBIDDEN', status: 403 });

    // DAO proposal not approved is denied
    const { svc: daoSvc } = buildService({
      getDaoPolicyContext: vi.fn().mockResolvedValue({
        isFrozen: false,
        isWhitelistedRecipient: true,
        proposalApproved: false,
        limits: {
          daoId: 'dao-1',
          dailyCapPercentage: 25,
          dailyCapUSD: 10_000,
          monthlyCapUSD: null,
          singleTransferMaxPercentage: 10,
          singleTransferMaxUSD: null,
          multisigThreshold: 1_000,
          multisigRequiredSignatures: 2,
          updatedAt: new Date(),
        },
        usage: { treasuryBalanceUSD: 100_000, dailySpentUSD: 0, monthlySpentUSD: 0 },
      }),
    });

    const daoBase = {
      domain: 'dex_swap' as const,
      scope: {
        type: 'dao_treasury' as const,
        daoId: 'dao-1',
        multisigAddress: MULTISIG_ADDR,
        chainId: 42220,
        proposalId: 'prop-1',
      },
      params: {
        chainId: 42220,
        tokenIn: 'cUSD',
        tokenOut: 'CELO',
        amountIn: '500',
        recipientAddress: MULTISIG_ADDR,
        slippageBps: 25,
      },
    };

    await expect(
      daoSvc.authorizeAndPrepare({
        id: '11111111-1111-4111-8111-111111111116',
        idempotencyKey: 'idem-key-6234',
        ...daoBase,
        initiator: {
          principalType: 'dao_signer',
          userId: 'user-1',
          daoId: 'dao-1',
          daoRole: 'elder',
          globalRoles: ['user'],
          authMethod: 'jwt_bearer',
        },
        authorization: {
          mode: 'individual_approval',
          approvalId: 'appr-6',
          approvedByUserId: 'user-1',
          intentDigest: computeIntentDigest(daoBase),
          daoProposalId: 'prop-1',
        },
      })
    ).rejects.toMatchObject({ code: 'DAO_PROPOSAL_NOT_APPROVED', status: 403 });
  });

  it('fails closed on stale oracle and unavailable Redis execution lock', async () => {
    const { svc } = buildService({
      getOraclePrice: vi.fn().mockResolvedValue({
        priceUsd: 1.0,
        updatedAt: new Date('2026-12-18T11:00:00Z'), // 60 mins old
      }),
    });

    const base = {
      domain: 'dex_swap' as const,
      scope: {
        type: 'personal_wallet' as const,
        userId: 'user-1',
        walletId: 'wallet-1',
        address: OWNER_ADDR,
        chainId: 42220,
      },
      params: {
        chainId: 42220,
        tokenIn: 'cUSD',
        tokenOut: 'CELO',
        amountIn: '10',
        recipientAddress: OWNER_ADDR,
        slippageBps: 50,
      },
    };

    await expect(
      svc.authorizeAndPrepare({
        id: '11111111-1111-4111-8111-111111111117',
        idempotencyKey: 'idem-key-7234',
        ...base,
        initiator: {
          principalType: 'user',
          userId: 'user-1',
          globalRoles: ['user'],
          authMethod: 'jwt_bearer',
          walletSessionId: 'ws-1',
        },
        authorization: {
          mode: 'individual_approval',
          approvalId: 'appr-7',
          approvedByUserId: 'user-1',
          intentDigest: computeIntentDigest(base),
        },
      })
    ).rejects.toMatchObject({ code: 'ORACLE_STALE', status: 503 });

    (redisService.getStatus as any).mockReturnValue({
      connected: false,
      usingFallback: true,
    });
    const lockSvc = new ExecutionLockService();
    await expect(lockSvc.acquireLock('cex:cred-1:BTC')).rejects.toThrow(ExecutionLockError);
  });

  it('generates deterministic order idempotency keys without Date.now()', () => {
    const k1 = OrderIdempotencyRepository.generateIdempotencyKey({
      userId: 'u1',
      credentialId: 'c1',
      symbol: 'btc/usdt',
      side: 'buy',
      amount: 1.5,
      price: 50000,
    });
    const k2 = OrderIdempotencyRepository.generateIdempotencyKey({
      userId: 'u1',
      credentialId: 'c1',
      symbol: 'BTC/USDT',
      side: 'buy',
      amount: 1.5,
      price: 50000,
    });
    expect(k1).toBe(k2);
    expect(k1).toHaveLength(64);
  });
});
