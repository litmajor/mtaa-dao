import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { findWallet, insertValues, selectRows, updateValues } = vi.hoisted(() => {
  process.env.KOTANIPAY_ONOFFRAMP_ENABLED = 'true';
  process.env.KOTANIPAY_API_KEY = 'test-api-key';
  process.env.KOTANIPAY_WEBHOOK_SECRET = 'test-webhook-secret';
  process.env.KOTANIPAY_ONOFFRAMP_WEBHOOK_URL = 'https://example.test/webhook';
  process.env.KOTANIPAY_ONOFFRAMP_SIGNATURE_MODE = 'raw-body-header';
  process.env.KOTANIPAY_V3_API_URL = 'https://sandbox-api.kotanipay.io/v3';

  return {
    findWallet: vi.fn(),
    insertValues: vi.fn(),
    selectRows: [] as unknown[][],
    updateValues: [] as Record<string, unknown>[],
  };
});

vi.mock('../db', () => ({
  db: {
    query: { wallets: { findFirst: findWallet } },
    insert: () => ({
      values: (values: Record<string, unknown>) => {
        insertValues(values);
        return {
          returning: async () => [{
            fiatCurrency: 'KES',
            token: 'CUSD',
            chain: 'CELO',
            ...values,
          }],
        };
      },
    }),
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => selectRows.shift() ?? [],
        }),
      }),
    }),
    update: () => ({
      set: (values: Record<string, unknown>) => {
        updateValues.push(values);
        return {
          where: () => ({
            returning: async () => values.status === 'initiating' ? [{ id: 'ramp-1' }] : [],
          }),
        };
      },
    }),
  },
}));

import { KotaniSelfCustodyRampService, RampServiceError } from '../services/kotaniSelfCustodyRampService';

describe('Kotani self-custody quote validation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    findWallet.mockResolvedValue({ address: '0x0000000000000000000000000000000000000001' });
    insertValues.mockClear();
    selectRows.length = 0;
    updateValues.length = 0;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    process.env.KOTANIPAY_V3_API_URL = 'https://sandbox-api.kotanipay.io/v3';
  });

  it('uses the approved sandbox root and retains a provider quote expiry', async () => {
    const expiry = new Date(Date.now() + 30_000).toISOString();
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      success: true,
      data: {
        id: 'rate-1',
        cryptoAmount: '25',
        value: '0.025',
        from: 'KES',
        to: 'CUSD',
        chain: 'CELO',
        token: 'CUSD',
        expiresAt: expiry,
      },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);

    await KotaniSelfCustodyRampService.createOnrampQuote({
      userId: 'user-1',
      phoneNumber: '+254712345678',
      walletAddress: '0x0000000000000000000000000000000000000001',
      fiatAmount: '1000',
    });

    expect(String(fetchMock.mock.calls[0][0])).toBe('https://sandbox-api.kotanipay.io/v3/rate/onramp');
    expect(insertValues).toHaveBeenCalledWith(expect.objectContaining({
      providerMetadata: { rateId: 'rate-1', quoteExpiresAt: expiry },
    }));
  });

  it('quotes and persists a selected USDC network pair', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      success: true,
      data: {
        id: 'rate-usdc',
        cryptoAmount: '7.5',
        value: '0.0075',
        from: 'KES',
        to: 'USDC',
      },
    }), { status: 201, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);

    await KotaniSelfCustodyRampService.createOnrampQuote({
      userId: 'user-1',
      phoneNumber: '+254712345678',
      walletAddress: '0x0000000000000000000000000000000000000001',
      fiatAmount: '1000',
      chain: 'BASE',
      token: 'USDC',
    });

    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
      from: 'KES',
      to: 'USDC',
      chain: 'BASE',
      hostedCheckout: false,
    });
    expect(insertValues).toHaveBeenCalledWith(expect.objectContaining({
      chain: 'BASE',
      token: 'USDC',
    }));
  });

  it('quotes selected USDT for an offramp and persists its network and token', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      success: true,
      data: {
        id: 'rate-usdt',
        cryptoAmount: '12.5',
        fiatAmount: '1600',
        value: '128',
        from: 'USDT',
        to: 'KES',
      },
    }), { status: 201, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);

    await KotaniSelfCustodyRampService.createOfframpQuote({
      userId: 'user-1',
      phoneNumber: '+254712345678',
      walletAddress: '0x0000000000000000000000000000000000000001',
      cryptoAmount: '12.5',
      chain: 'CELO',
      token: 'USDT',
    });

    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
      from: 'USDT',
      to: 'KES',
      cryptoAmount: 12.5,
    });
    expect(insertValues).toHaveBeenCalledWith(expect.objectContaining({
      chain: 'CELO',
      token: 'USDT',
    }));
  });

  it('rejects unsupported token/network pairs before calling KotaniPay', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(KotaniSelfCustodyRampService.createOnrampQuote({
      userId: 'user-1',
      phoneNumber: '+254712345678',
      walletAddress: '0x0000000000000000000000000000000000000001',
      fiatAmount: '1000',
      chain: 'BASE',
      token: 'USDT',
    })).rejects.toMatchObject<Partial<RampServiceError>>({
      code: 'UNSUPPORTED_RAMP_ASSET',
      statusCode: 400,
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(insertValues).not.toHaveBeenCalled();
  });

  it('marks a definitively rejected provider initiation as failed, not uncertain', async () => {
    const transaction = {
      id: 'ramp-1',
      userId: 'user-1',
      referenceId: 'ref-1',
      direction: 'offramp',
      status: 'quoted',
      fiatCurrency: 'KES',
      fiatAmount: '100',
      cryptoAmount: '1',
      chain: 'CELO',
      token: 'USDC',
      phoneNumber: '+254712345678',
      walletAddress: '0x0000000000000000000000000000000000000001',
      createdAt: new Date(),
      providerMetadata: {
        rateId: 'rate-1',
        quoteExpiresAt: new Date(Date.now() + 30_000).toISOString(),
      },
    };
    selectRows.push([transaction], [{ firstName: 'Test', lastName: 'User' }]);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      success: false,
      message: 'This asset and network are not enabled for this account.',
    }), { status: 400, headers: { 'Content-Type': 'application/json' } })));

    await expect(KotaniSelfCustodyRampService.initiate('user-1', 'ref-1'))
      .rejects.toMatchObject({ code: 'PROVIDER_REJECTED', statusCode: 422 });
    expect(updateValues.map((values) => values.status)).toEqual(['initiating', 'failed']);
    expect(updateValues[1].providerMetadata).toMatchObject({
      rateId: 'rate-1',
      providerRejection: { statusCode: 400 },
    });
  });

  it('composes the production v3 path and accepts no sandbox fallback in production', async () => {
    const originalNodeEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'production';
      process.env.KOTANIPAY_V3_API_URL = 'https://api.kotanipay.io/api/v3';
      const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
        success: true,
        data: { id: 'rate-prod', cryptoAmount: '25', from: 'KES', to: 'CUSD' },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
      vi.stubGlobal('fetch', fetchMock);

      await KotaniSelfCustodyRampService.createOnrampQuote({
        userId: 'user-1',
        phoneNumber: '+254712345678',
        walletAddress: '0x0000000000000000000000000000000000000001',
        fiatAmount: '1000',
      });

      expect(String(fetchMock.mock.calls[0][0])).toBe('https://api.kotanipay.io/api/v3/rate/onramp');
    } finally {
      process.env.NODE_ENV = originalNodeEnv;
    }
  });

  it('rejects a quote for an unexpected chain or token before persisting it', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      success: true,
      data: {
        id: 'rate-2',
        cryptoAmount: '25',
        from: 'KES',
        to: 'CUSD',
        chain: 'BASE',
        token: 'CUSD',
      },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })));

    await expect(KotaniSelfCustodyRampService.createOnrampQuote({
      userId: 'user-1',
      phoneNumber: '+254712345678',
      walletAddress: '0x0000000000000000000000000000000000000001',
      fiatAmount: '1000',
    })).rejects.toMatchObject<Partial<RampServiceError>>({
      code: 'PROVIDER_QUOTE_INVALID',
      statusCode: 502,
    });
    expect(insertValues).not.toHaveBeenCalled();
  });

  it('rejects an already-expired provider quote before persisting it', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      success: true,
      data: {
        id: 'rate-3',
        cryptoAmount: '25',
        from: 'KES',
        to: 'CUSD',
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })));

    await expect(KotaniSelfCustodyRampService.createOnrampQuote({
      userId: 'user-1',
      phoneNumber: '+254712345678',
      walletAddress: '0x0000000000000000000000000000000000000001',
      fiatAmount: '1000',
    })).rejects.toMatchObject<Partial<RampServiceError>>({
      code: 'PROVIDER_QUOTE_INVALID',
      statusCode: 502,
    });
    expect(insertValues).not.toHaveBeenCalled();
  });
});
