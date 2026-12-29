import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { ethers } from 'ethers';
import {
  DeploymentVerificationError,
  verifyOnChainVaultDeployment,
} from '../services/vault/vault-deployment-verifier';

// ── 1. Independent On-Chain Deployment Verifier Tests ────────────────────────

describe('verifyOnChainVaultDeployment', () => {
  const factoryAddr = '0x1111111111111111111111111111111111111111';
  const vaultAddr = '0x2222222222222222222222222222222222222222';
  const ownerAddr = '0x3333333333333333333333333333333333333333';
  const assetAddr = '0x4444444444444444444444444444444444444444';
  const attackerAddr = '0x9999999999999999999999999999999999999999';
  const txHash = '0x' + 'ab'.repeat(32);
  const deploymentRef = ethers.keccak256(ethers.toUtf8Bytes('vault-1'));

  const savingsFactoryIface = new ethers.Interface([
    'event SavingsVaultDeployed(address indexed vault, address indexed owner, address indexed asset, bytes32 deploymentRef, uint8 withdrawalPolicy, uint256 chainId, uint256 timestamp)',
  ]);
  const factoryCallIface = new ethers.Interface([
    'function isLegitimateVault(address vault) view returns (bool)',
  ]);
  const vaultCallIface = new ethers.Interface([
    'function owner() view returns (address)',
    'function asset() view returns (address)',
    'function withdrawalPolicy() view returns (uint8)',
    'function vaultMaturityAt() view returns (uint64)',
  ]);

  function makeEncodedLog(overrides?: {
    vault?: string;
    owner?: string;
    asset?: string;
    ref?: string;
    policy?: number;
  }) {
    const encoded = savingsFactoryIface.encodeEventLog(
      savingsFactoryIface.getEvent('SavingsVaultDeployed')!,
      [
        overrides?.vault ?? vaultAddr,
        overrides?.owner ?? ownerAddr,
        overrides?.asset ?? assetAddr,
        overrides?.ref ?? deploymentRef,
        overrides?.policy ?? 1,
        42220n,
        1700000000n,
      ],
    );
    return {
      address: factoryAddr,
      topics: encoded.topics,
      data: encoded.data,
    };
  }

  function makeMockProvider(opts?: {
    chainId?: bigint;
    tx?: any;
    receipt?: any;
    isLegitimate?: boolean;
    onChainOwner?: string;
    onChainAsset?: string;
    withdrawalPolicy?: number;
    vaultMaturityAt?: bigint;
  }) {
    return {
      getNetwork: async () => ({ chainId: opts?.chainId ?? 42220n }),
      getTransaction: async () =>
        opts && 'tx' in opts
          ? opts.tx
          : { hash: txHash, from: ownerAddr, to: factoryAddr },
      getTransactionReceipt: async () =>
        opts && 'receipt' in opts
          ? opts.receipt
          : {
              status: 1,
              to: factoryAddr,
              blockNumber: 12345,
              logs: [makeEncodedLog()],
            },
      call: async (txReq: { to: string; data: string }) => {
        const to = String(txReq.to).toLowerCase();
        const data = String(txReq.data);
        if (to === factoryAddr.toLowerCase()) {
          return factoryCallIface.encodeFunctionResult('isLegitimateVault', [
            opts?.isLegitimate ?? true,
          ]);
        }
        if (to === vaultAddr.toLowerCase()) {
          if (data.startsWith(vaultCallIface.getFunction('owner')!.selector)) {
            return vaultCallIface.encodeFunctionResult('owner', [opts?.onChainOwner ?? ownerAddr]);
          }
          if (data.startsWith(vaultCallIface.getFunction('asset')!.selector)) {
            return vaultCallIface.encodeFunctionResult('asset', [opts?.onChainAsset ?? assetAddr]);
          }
          if (data.startsWith(vaultCallIface.getFunction('withdrawalPolicy')!.selector)) {
            return vaultCallIface.encodeFunctionResult('withdrawalPolicy', [
              opts?.withdrawalPolicy ?? 1,
            ]);
          }
          if (data.startsWith(vaultCallIface.getFunction('vaultMaturityAt')!.selector)) {
            return vaultCallIface.encodeFunctionResult('vaultMaturityAt', [
              opts?.vaultMaturityAt ?? 1800000000n,
            ]);
          }
        }
        throw new Error(`Unexpected call to ${to}`);
      },
    } as unknown as ethers.Provider;
  }

  it('verifies a valid SavingsVaultFactory deployment end-to-end', async () => {
    const provider = makeMockProvider();
    const res = await verifyOnChainVaultDeployment(
      {
        vaultId: 'vault-1',
        vaultType: 'locked_savings',
        contractAddress: vaultAddr,
        deploymentTxHash: txHash,
        expectedOwnerWallet: ownerAddr,
        expectedChainId: 42220,
        expectedFactoryAddress: factoryAddr,
        expectedAssetAddress: assetAddr,
        expectedDeploymentRef: deploymentRef,
      },
      provider,
    );

    expect(res.verified).toBe(true);
    expect(res.chainId).toBe(42220);
    expect(res.factoryAddress).toBe(factoryAddr);
    expect(res.onChainOwner).toBe(ownerAddr);
    expect(res.withdrawalPolicy).toBe(1);
  });

  it('rejects failed transactions, missing receipts, wrong factory, and mismatched chainId', async () => {
    await expect(
      verifyOnChainVaultDeployment(
        {
          vaultId: 'v1',
          vaultType: 'savings',
          contractAddress: vaultAddr,
          deploymentTxHash: txHash,
          expectedOwnerWallet: ownerAddr,
          expectedChainId: 42220,
          expectedFactoryAddress: factoryAddr,
        },
        makeMockProvider({ receipt: { status: 0, to: factoryAddr, logs: [] } }),
      ),
    ).rejects.toMatchObject({ code: 'DEPLOYMENT_TX_FAILED' });

    await expect(
      verifyOnChainVaultDeployment(
        {
          vaultId: 'v1',
          vaultType: 'savings',
          contractAddress: vaultAddr,
          deploymentTxHash: txHash,
          expectedOwnerWallet: ownerAddr,
          expectedChainId: 42220,
          expectedFactoryAddress: factoryAddr,
        },
        makeMockProvider({ receipt: null }),
      ),
    ).rejects.toMatchObject({ code: 'RECEIPT_NOT_FOUND' });

    await expect(
      verifyOnChainVaultDeployment(
        {
          vaultId: 'v1',
          vaultType: 'savings',
          contractAddress: vaultAddr,
          deploymentTxHash: txHash,
          expectedOwnerWallet: ownerAddr,
          expectedChainId: 42220,
          expectedFactoryAddress: factoryAddr,
        },
        makeMockProvider({
          tx: { hash: txHash, from: ownerAddr, to: attackerAddr },
          receipt: { status: 1, to: attackerAddr, blockNumber: 1, logs: [] },
        }),
      ),
    ).rejects.toMatchObject({ code: 'WRONG_FACTORY' });

    await expect(
      verifyOnChainVaultDeployment(
        {
          vaultId: 'v1',
          vaultType: 'savings',
          contractAddress: vaultAddr,
          deploymentTxHash: txHash,
          expectedOwnerWallet: ownerAddr,
          expectedChainId: 42220,
          expectedFactoryAddress: factoryAddr,
        },
        makeMockProvider({ chainId: 8453n }),
      ),
    ).rejects.toMatchObject({ code: 'CHAIN_MISMATCH' });
  });

  it('rejects unrecognized clones, wrong owner, wrong asset, and policy mismatch', async () => {
    await expect(
      verifyOnChainVaultDeployment(
        {
          vaultId: 'v1',
          vaultType: 'savings',
          contractAddress: vaultAddr,
          deploymentTxHash: txHash,
          expectedOwnerWallet: ownerAddr,
          expectedChainId: 42220,
          expectedFactoryAddress: factoryAddr,
        },
        makeMockProvider({ isLegitimate: false }),
      ),
    ).rejects.toMatchObject({ code: 'UNRECOGNIZED_VAULT' });

    await expect(
      verifyOnChainVaultDeployment(
        {
          vaultId: 'v1',
          vaultType: 'savings',
          contractAddress: vaultAddr,
          deploymentTxHash: txHash,
          expectedOwnerWallet: ownerAddr,
          expectedChainId: 42220,
          expectedFactoryAddress: factoryAddr,
        },
        makeMockProvider({ onChainOwner: attackerAddr }),
      ),
    ).rejects.toMatchObject({ code: 'ONCHAIN_OWNER_MISMATCH' });

    await expect(
      verifyOnChainVaultDeployment(
        {
          vaultId: 'v1',
          vaultType: 'savings',
          contractAddress: vaultAddr,
          deploymentTxHash: txHash,
          expectedOwnerWallet: ownerAddr,
          expectedChainId: 42220,
          expectedFactoryAddress: factoryAddr,
          expectedAssetAddress: attackerAddr,
        },
        makeMockProvider(),
      ),
    ).rejects.toMatchObject({ code: 'ASSET_MISMATCH' });

    await expect(
      verifyOnChainVaultDeployment(
        {
          vaultId: 'v1',
          vaultType: 'locked_savings',
          contractAddress: vaultAddr,
          deploymentTxHash: txHash,
          expectedOwnerWallet: ownerAddr,
          expectedChainId: 42220,
          expectedFactoryAddress: factoryAddr,
        },
        makeMockProvider({ withdrawalPolicy: 0 }),
      ),
    ).rejects.toMatchObject({ code: 'POLICY_MISMATCH' });
  });
});

// ── 2. Route Lifecycle Tests (Create -> Pending -> Confirm -> Idempotent -> Fail/Retry -> Accounting) ──

const mockState: {
  vaults: any[];
  txs: any[];
  useMockVerifier: boolean;
  verifyImpl: any;
} = {
  vaults: [],
  txs: [],
  useMockVerifier: false,
  verifyImpl: vi.fn(),
};

vi.mock('../auth', () => ({
  authenticate: (req: any, _res: any, next: any) => {
    req.user = { id: 'user-1', walletAddress: '0x3333333333333333333333333333333333333333' };
    next();
  },
}));

vi.mock('../middleware/rateLimit', () => ({
  rateLimitPerUser: () => (_req: any, _res: any, next: any) => next(),
}));

vi.mock('../services/auditConsolidated', () => ({
  logConsolidatedAuditEvent: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../middleware/websocket-event-emitter', () => ({
  getEventEmitter: () => ({ emitActivity: vi.fn() }),
}));

vi.mock('../services/vault/vault-deployment-verifier', async () => {
  const actual = await vi.importActual<typeof import('../services/vault/vault-deployment-verifier')>(
    '../services/vault/vault-deployment-verifier',
  );
  return {
    ...actual,
    verifyOnChainVaultDeployment: (...args: any[]) =>
      mockState.useMockVerifier
        ? mockState.verifyImpl(...args)
        : actual.verifyOnChainVaultDeployment(...(args as [any, any])),
  };
});

vi.mock('../db', async () => {
  const storage = await vi.importActual<any>('../storage');
  return {
    ...storage,
    db: {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [],
            then: (resolve: any) => resolve(mockState.txs),
          }),
        }),
      }),
    },
  };
});

vi.mock('../storage', () => {
  const makeChain = (rows: any[]) => ({
    where: () => ({
      limit: async () => rows,
      then: (resolve: any) => resolve(rows),
    }),
    limit: async () => rows,
  });

  return {
    db: {
      select: (cols?: any) => ({
        from: (table: any) => {
          // Determine table by column shape or fallback to mockState
          if (cols && 'walletAddress' in cols) {
            return makeChain([{ walletAddress: '0x3333333333333333333333333333333333333333' }]);
          }
          if (cols && 'id' in cols && Object.keys(cols).length === 1) {
            // Duplicate address check -> return empty unless address matches another vault
            return makeChain([]);
          }
          return {
            where: () => {
              const rows = mockState.txs.length && table?.vaultId ? mockState.txs : mockState.vaults;
              return {
                limit: async () => mockState.vaults.slice(0, 1),
                then: (resolve: any) => resolve(rows),
              };
            },
          };
        },
      }),
      insert: () => ({
        values: async (val: any) => {
          mockState.vaults.push(val);
          return [val];
        },
      }),
      update: () => ({
        set: (patch: any) => ({
          where: () => ({
            returning: async () => {
              Object.assign(mockState.vaults[0], patch);
              return [mockState.vaults[0]];
            },
          }),
        }),
      }),
    },
  };
});

describe('Vault deployment lifecycle routes', () => {
  let app: express.Express;

  beforeAll(async () => {
    const { default: router } = await import('../routes/v1/wallets/vaults');
    app = express();
    app.use(express.json());
    app.use('/api/v1/wallets/vaults', router);
  }, 30000);

  beforeEach(() => {
    mockState.vaults = [];
    mockState.txs = [];
    mockState.useMockVerifier = true;
    mockState.verifyImpl.mockReset();
  });

  it('creates savings vault in DEPLOYMENT_PENDING, verifies deployment, handles idempotency and failure recovery', async () => {
    // 1. Create savings vault -> must enter DEPLOYMENT_PENDING
    const createRes = await request(app)
      .post('/api/v1/wallets/vaults')
      .send({
        name: 'Emergency Fund',
        vaultType: 'savings',
        primaryCurrency: 'cUSD',
      });

    expect(createRes.status).toBe(201);
    const vaultId = createRes.body.vaultId;
    expect(mockState.vaults[0].status).toBe('DEPLOYMENT_PENDING');
    expect(mockState.vaults[0].isActive).toBe(false);
    expect(mockState.vaults[0].address).toBeNull();

    // 2. Reject failed verification before marking ACTIVE
    mockState.verifyImpl.mockRejectedValueOnce(
      new DeploymentVerificationError('RECEIPT_NOT_FOUND', 'Receipt missing', 400),
    );
    const badConfirm = await request(app)
      .post(`/api/v1/wallets/vaults/${vaultId}/confirm-deployment`)
      .send({
        contractAddress: '0x2222222222222222222222222222222222222222',
        deploymentTxHash: '0x' + 'ab'.repeat(32),
      });
    expect(badConfirm.status).toBe(400);
    expect(badConfirm.body.code).toBe('RECEIPT_NOT_FOUND');
    expect(mockState.vaults[0].status).toBe('DEPLOYMENT_PENDING');

    // 3. Mark failed deployment and recover via retry=true
    const failRes = await request(app)
      .post(`/api/v1/wallets/vaults/${vaultId}/fail-deployment`)
      .send({ reason: 'User rejected tx' });
    expect(failRes.status).toBe(200);
    expect(mockState.vaults[0].status).toBe('DEPLOYMENT_FAILED');
    expect(mockState.vaults[0].isActive).toBe(false);

    const retryRes = await request(app)
      .post(`/api/v1/wallets/vaults/${vaultId}/fail-deployment`)
      .send({ retry: true });
    expect(retryRes.status).toBe(200);
    expect(mockState.vaults[0].status).toBe('DEPLOYMENT_PENDING');

    // 4. Independent verification succeeds -> becomes ACTIVE
    mockState.verifyImpl.mockResolvedValueOnce({
      verified: true,
      chainId: 42220,
      factoryAddress: '0x1111111111111111111111111111111111111111',
      contractAddress: '0x2222222222222222222222222222222222222222',
      deploymentTxHash: '0x' + 'ab'.repeat(32),
      onChainOwner: '0x3333333333333333333333333333333333333333',
      onChainAsset: '0x4444444444444444444444444444444444444444',
      withdrawalPolicy: 0,
      vaultMaturityAt: 0,
      blockNumber: 100,
    });
    const confirmRes = await request(app)
      .post(`/api/v1/wallets/vaults/${vaultId}/confirm-deployment`)
      .send({
        contractAddress: '0x2222222222222222222222222222222222222222',
        deploymentTxHash: '0x' + 'ab'.repeat(32),
      });
    expect(confirmRes.status).toBe(200);
    expect(confirmRes.body.vault.status).toBe('ACTIVE');
    expect(confirmRes.body.vault.isActive).toBe(true);

    // 5. Idempotent duplicate confirmation
    const dupRes = await request(app)
      .post(`/api/v1/wallets/vaults/${vaultId}/confirm-deployment`)
      .send({
        contractAddress: '0x2222222222222222222222222222222222222222',
        deploymentTxHash: '0x' + 'ab'.repeat(32),
      });
    expect(dupRes.status).toBe(200);
    expect(dupRes.body.alreadyConfirmed).toBe(true);

    // 6. Conflicting address rejected with 409
    const conflictRes = await request(app)
      .post(`/api/v1/wallets/vaults/${vaultId}/confirm-deployment`)
      .send({
        contractAddress: '0x5555555555555555555555555555555555555555',
        deploymentTxHash: '0x' + 'cd'.repeat(32),
      });
    expect(conflictRes.status).toBe(409);

    // 7. Financial accounting separates principal, NAV, zero yield, withdrawable, pending, failed
    mockState.txs = [
      { vaultId, transactionType: 'deposit', status: 'completed', amount: '100' },
      { vaultId, transactionType: 'withdrawal', status: 'completed', amount: '25' },
      { vaultId, transactionType: 'withdrawal', status: 'pending', amount: '10' },
      { vaultId, transactionType: 'withdrawal', status: 'failed', amount: '5' },
    ];
    const acctRes = await request(app).get(`/api/v1/wallets/vaults/${vaultId}/accounting`);
    expect(acctRes.status).toBe(200);
    expect(acctRes.body.freshnessState).toBe('unavailable');
    expect(acctRes.body.accounting).toMatchObject({
      principalDeposited: '100.0',
      principalWithdrawn: '25.0',
      activePrincipal: '75.0',
      currentNav: '75.0',
      realizedYield: '0',
      accruedYield: '0',
      withdrawableAmount: '65.0',
      lockedAmount: '0.0',
      pendingWithdrawal: '10.0',
      failedWithdrawal: '5.0',
    });
  });

  it('validates config, maturity policies, unsupported asset/network, and contribution schedule updates', async () => {
    const cfgRes = await request(app).get('/api/v1/wallets/vaults/config');
    expect(cfgRes.status).toBe(200);
    expect(cfgRes.body.success).toBe(true);
    expect(Array.isArray(cfgRes.body.networks)).toBe(true);
    expect(cfgRes.body.networks.some((n: any) => n.chainId === 42220)).toBe(true);

    // Reject unsupported network
    const badNet = await request(app)
      .post('/api/v1/wallets/vaults')
      .send({
        name: 'Bad Net',
        vaultType: 'savings',
        primaryCurrency: 'cUSD',
        chainId: 999999,
      });
    expect(badNet.status).toBe(400);

    // Reject invalid past maturity for vault_maturity
    const badMat = await request(app)
      .post('/api/v1/wallets/vaults')
      .send({
        name: 'Past Lock',
        vaultType: 'locked_savings',
        primaryCurrency: 'cUSD',
        chainId: 42220,
        withdrawalPolicy: 'vault_maturity',
        vaultMaturityAt: 1000,
      });
    expect(badMat.status).toBe(400);

    // Create valid deposit_maturity vault with weekly schedule
    const createDepMat = await request(app)
      .post('/api/v1/wallets/vaults')
      .send({
        name: 'Tranche Vault',
        vaultType: 'locked_savings',
        primaryCurrency: 'cUSD',
        chainId: 42220,
        withdrawalPolicy: 'deposit_maturity',
        depositLockDays: 30,
        cadence: 'weekly',
        targetAmount: '50',
      });
    expect(createDepMat.status).toBe(201);
    expect(createDepMat.body.status).toBe('DEPLOYMENT_PENDING');
    expect(createDepMat.body.deploymentParams.withdrawalPolicy).toBe('deposit_maturity');
    expect(createDepMat.body.deploymentParams.defaultLockDuration).toBe(30 * 86400);

    const vaultId = createDepMat.body.vaultId;

    // Invalid custom schedule without interval rejected
    const badSched = await request(app)
      .patch(`/api/v1/wallets/vaults/${vaultId}/schedule`)
      .send({ cadence: 'custom', customIntervalSeconds: 0 });
    expect(badSched.status).toBe(400);

    // Valid quarterly schedule update preserves automationMode='manual'
    const goodSched = await request(app)
      .patch(`/api/v1/wallets/vaults/${vaultId}/schedule`)
      .send({ cadence: 'quarterly', targetAmount: '150' });
    expect(goodSched.status).toBe(200);
    expect(goodSched.body.schedule.cadence).toBe('quarterly');
    expect(goodSched.body.schedule.automationMode).toBe('manual');
  });
});
