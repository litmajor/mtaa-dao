import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Request, Response, NextFunction } from 'express';

import { checkAmountThreshold, optionalPINVerification } from '../middleware/pin-verification';
import * as walletSessionService from '../services/wallet-session-service';
import * as requestUser from '../utils/requestUser';
import { ExchangeRateService } from '../services/exchangeRateService';
import { priceOracle } from '../services/priceOracle';
import { db } from '../db';

describe('PIN verification security hardening', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    delete process.env.PIN_LARGE_TRANSFER_MAX_AGE_MS;
  });

  it('rejects optional PIN sessions when the authenticated user does not match the token owner', async () => {
    vi.spyOn(walletSessionService, 'verifySessionToken').mockResolvedValue({
      valid: true,
      userId: 'other-user',
      walletId: 'wallet-2',
    });
    vi.spyOn(requestUser, 'getRequestUserId').mockReturnValue('current-user');

    const req = {
      headers: { 'x-wallet-session': 'token-123' },
      user: { id: 'current-user' },
    } as unknown as Request;
    const res = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
    } as unknown as Response;
    const next = vi.fn() as NextFunction;

    await optionalPINVerification(req, res, next);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
    expect(req.walletSession).toBeUndefined();
  });

  it('fails closed when amount parsing throws instead of continuing the request', () => {
    const req = {
      body: {},
      walletSession: {
        valid: true,
        userId: 'user-1',
        walletId: 'wallet-1',
        connectedAt: new Date(Date.now() - 60_000),
      },
    } as any;
    const res = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
    } as unknown as Response;
    const next = vi.fn() as NextFunction;

    Object.defineProperty(req.body, 'amount', {
      get: () => {
        throw new Error('invalid amount');
      },
      configurable: true,
    });

    checkAmountThreshold('1000')(req, res, next);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(next).not.toHaveBeenCalled();
  });

  it('rejects malformed amount input instead of silently skipping the threshold check', () => {
    const req = {
      body: { amount: 'abc' },
      walletSession: {
        valid: true,
        userId: 'user-1',
        walletId: 'wallet-1',
        connectedAt: new Date(),
      },
    } as any;
    const res = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
    } as unknown as Response;
    const next = vi.fn() as NextFunction;

    checkAmountThreshold('1000')(req, res, next);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(next).not.toHaveBeenCalled();
  });

  it('handles serialized timestamp strings without crashing and enforces recent PIN freshness', () => {
    const req = {
      body: { amount: '2000' },
      walletSession: {
        valid: true,
        userId: 'user-1',
        walletId: 'wallet-1',
        connectedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
      },
    } as any;
    const res = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
      set: vi.fn(),
    } as unknown as Response;
    const next = vi.fn() as NextFunction;

    expect(() => checkAmountThreshold('1000')(req, res, next)).not.toThrow();
    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  it('normalizes KES transfers to USD instead of treating 1 KES as 1 USD', async () => {
    vi.spyOn(ExchangeRateService, 'getUSDtoKESRate').mockResolvedValue(130);

    const req = {
      body: { amount: '15000', currency: 'KES' }, // ~$115.38 USD <= $1000 threshold
      walletSession: {
        valid: true,
        userId: 'user-1',
        walletId: 'wallet-1',
        connectedAt: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
      },
    } as any;
    const res = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
    } as unknown as Response;
    const next = vi.fn() as NextFunction;

    checkAmountThreshold('1000')(req, res, next);
    await vi.waitFor(() => expect(next).toHaveBeenCalled());
    expect(res.status).not.toHaveBeenCalled();
  });

  it('normalizes crypto token amounts to USD via priceOracle', async () => {
    vi.spyOn(priceOracle, 'getPrice').mockResolvedValue({
      symbol: 'ETH',
      name: 'Ethereum',
      priceUsd: 3000,
      priceChange24h: 0,
      marketCap: 0,
      volume24h: 0,
      lastUpdated: new Date(),
    });

    const req = {
      body: { amount: '1.5', currency: 'ETH' }, // $4500 USD > $2000 threshold
      walletSession: {
        valid: true,
        userId: 'user-1',
        walletId: 'wallet-1',
        connectedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
      },
    } as any;
    const res = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
    } as unknown as Response;
    const next = vi.fn() as NextFunction;

    checkAmountThreshold('2000')(req, res, next);
    await vi.waitFor(() => expect(res.status).toHaveBeenCalledWith(401));
    expect(next).not.toHaveBeenCalled();
  });

  it('honors per-user approvalThreshold and requires 2FA when twoFactorEnabled is true', async () => {
    vi.spyOn(requestUser, 'getRequestUserId').mockReturnValue('user-1');
    const secRows = [{
      requiresApprovalAboveThreshold: true,
      approvalThreshold: '100',
      twoFactorEnabled: true,
    }];
    vi.spyOn(db, 'select').mockImplementation(() => ({
      from: () => ({
        where: () => ({
          limit: async () => secRows,
        }),
        innerJoin: () => ({
          where: () => ({
            limit: async () => [],
          }),
        }),
      }),
    }) as any);

    const req = {
      headers: {},
      body: { amount: '250', currency: 'USD' }, // > user's $100 cap (below $5000 route cap)
      user: { id: 'user-1' },
      walletSession: {
        valid: true,
        userId: 'user-1',
        walletId: 'wallet-1',
        connectedAt: new Date().toISOString(),
      },
    } as any;
    const res = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
    } as unknown as Response;
    const next = vi.fn() as NextFunction;

    checkAmountThreshold('5000')(req, res, next);
    await vi.waitFor(() => expect(res.status).toHaveBeenCalledWith(403));
    expect((res.json as any).mock.calls[0][0].code).toBe('TWO_FACTOR_REQUIRED');
    expect(next).not.toHaveBeenCalled();
  });

  it('fails closed with 503 when non-USD price conversion fails', async () => {
    vi.spyOn(ExchangeRateService, 'getUSDtoKESRate').mockRejectedValue(new Error('oracle down'));

    const req = {
      body: { amount: '5000', currency: 'KES' },
      walletSession: {
        valid: true,
        userId: 'user-1',
        walletId: 'wallet-1',
        connectedAt: new Date().toISOString(),
      },
    } as any;
    const res = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
    } as unknown as Response;
    const next = vi.fn() as NextFunction;

    checkAmountThreshold('1000')(req, res, next);
    await vi.waitFor(() => expect(res.status).toHaveBeenCalledWith(503));
    expect((res.json as any).mock.calls[0][0].code).toBe('PRICE_UNAVAILABLE');
    expect(next).not.toHaveBeenCalled();
  });
});
