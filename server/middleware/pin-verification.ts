/**
 * PIN Verification Middleware
 * Ensures PIN-protected operations (withdrawals, transfers, etc.) are verified
 * Works with existing wallet sessions
 */

import type { Request, Response, NextFunction } from 'express';
import { eq, and } from 'drizzle-orm';
import { db } from '../db';
import { wallets, walletSecuritySettings } from '../../shared/schema';
import { accounts, accountSettings } from '../../shared/accountSchema';
import { verifySessionToken } from '../services/wallet-session-service';
import { ExchangeRateService } from '../services/exchangeRateService';
import { priceOracle } from '../services/priceOracle';
import { logger } from '../utils/logger';
import { getRequestUserId } from '../utils/requestUser';

export interface PINProtectedRequest extends Request {
  walletSession?: {
    valid: boolean;
    walletId?: string;
    userId?: string;
    expiresAt?: Date;
    connectedAt?: Date;
    lastAccessedAt?: Date;
  };
}

/**
 * Middleware to require active wallet session with PIN verification
 * Used for sensitive operations: withdrawals, transfers, asset operations
 */
export async function requirePINVerification(
  req: PINProtectedRequest,
  res: Response,
  next: NextFunction
) {
  try {
    // Get session token from header
    const sessionToken = req.headers['x-wallet-session'] as string;

    if (!sessionToken) {
      logger.warn(`PIN operation attempted without session: ${req.path}`);
      return res.status(401).json({
        success: false,
        error: 'PIN verification required. Please unlock wallet with PIN first.',
        code: 'PIN_VERIFICATION_REQUIRED',
      });
    }

    // Verify session token
    const sessionResult = await verifySessionToken(sessionToken);

    if (!sessionResult.valid) {
      logger.warn(`Invalid or expired session attempted: ${req.path}`);
      return res.status(401).json({
        success: false,
        error: 'Session expired or invalid. Please unlock wallet again.',
        code: 'SESSION_EXPIRED',
      });
    }

    // Verify user matches
    const userId = getRequestUserId(req);
    if (!userId || userId !== sessionResult.userId) {
      logger.warn(`Session user mismatch: ${sessionResult.userId} vs ${userId}`);
      return res.status(403).json({
        success: false,
        error: 'Session does not belong to this user.',
        code: 'UNAUTHORIZED_SESSION',
      });
    }

    // Check if session is expiring soon (within 5 minutes)
    if (sessionResult.expiresAt) {
      const now = new Date();
      const fiveMinutes = 5 * 60 * 1000;
      if (sessionResult.expiresAt.getTime() - now.getTime() < fiveMinutes) {
        // Warn about expiring session but allow operation
        res.set('X-Session-Expiring-Soon', 'true');
        logger.info(`Session expiring soon for user ${userId}`);
      }
    }

    // Attach session info to request
    req.walletSession = sessionResult;

    // Log the PIN-protected operation
    logger.info(`PIN-verified operation: ${req.method} ${req.path}`, {
      userId: sessionResult.userId,
      walletId: sessionResult.walletId,
    });

    next();
  } catch (error) {
    logger.error('PIN verification middleware error:', error);
    res.status(500).json({
      success: false,
      error: 'PIN verification failed',
      code: 'PIN_VERIFICATION_ERROR',
    });
  }
}

/**
 * Alternative: Optional PIN verification
 * Allows operation but includes session info if available
 * Used for operations that can work with or without PIN
 */
export async function optionalPINVerification(
  req: PINProtectedRequest,
  res: Response,
  next: NextFunction
) {
  try {
    const sessionToken = req.headers['x-wallet-session'] as string;
    const requestUserId = getRequestUserId(req);

    if (sessionToken) {
      const sessionResult = await verifySessionToken(sessionToken);

      if (sessionResult.valid) {
        if (!requestUserId || requestUserId !== sessionResult.userId) {
          logger.warn(`Optional PIN request blocked for mismatched session owner: ${sessionResult.userId} vs ${requestUserId}`);
          return res.status(403).json({
            success: false,
            error: 'Session does not belong to this user.',
            code: 'UNAUTHORIZED_SESSION',
          });
        }

        req.walletSession = sessionResult;
      }
    }

    next();
  } catch (error) {
    logger.error('Optional PIN verification error:', error);
    return res.status(500).json({
      success: false,
      error: 'PIN verification failed',
      code: 'PIN_VERIFICATION_ERROR',
    });
  }
}

/**
 * Middleware to verify PIN matches a specific wallet
 * Used when multiple wallets exist and we need to ensure correct one is accessed
 */
export async function verifyWalletAccess(
  req: PINProtectedRequest,
  res: Response,
  next: NextFunction
) {
  try {
    if (!req.walletSession?.valid) {
      return res.status(401).json({
        success: false,
        error: 'Wallet session not valid',
      });
    }

    // Get wallet ID from request params or body
    const requestedWalletId = req.params.walletId || req.body?.walletId;

    if (!requestedWalletId) {
      return res.status(400).json({
        success: false,
        error: 'Wallet ID required',
      });
    }

    // Verify requested wallet matches session wallet
    if (requestedWalletId !== req.walletSession.walletId) {
      logger.warn(
        `Wallet mismatch: requested ${requestedWalletId} but session has ${req.walletSession.walletId}`
      );
      return res.status(403).json({
        success: false,
        error: 'Wallet does not match active session',
        code: 'WALLET_MISMATCH',
      });
    }

    next();
  } catch (error) {
    logger.error('Wallet access verification error:', error);
    res.status(500).json({
      success: false,
      error: 'Wallet verification failed',
    });
  }
}

export interface AmountThresholdOptions {
  defaultThresholdUsd?: string | number;
  defaultCurrency?: string;
}

const USD_STABLE_SYMBOLS = new Set([
  'USD', 'USDC', 'USDT', 'CUSD', 'DAI', 'BUSD', 'USDC.E', 'AXLUSDC', 'PYUSD', 'FDUSD',
]);

function extractRequestCurrency(req: Request, fallbackCurrency: string): string {
  const body = req.body as Record<string, any> | undefined;
  const candidate =
    body?.currency ||
    body?.tokenSymbol ||
    body?.symbol ||
    body?.fromToken ||
    body?.token ||
    body?.quote?.fromToken?.symbol ||
    body?.quote?.fromTokenSymbol;
  if (typeof candidate === 'string' && candidate.trim().length > 0 && !candidate.startsWith('0x')) {
    return candidate.trim().toUpperCase();
  }
  return fallbackCurrency.toUpperCase();
}

async function convertToUsd(amount: number, currency: string): Promise<number> {
  const upper = currency.toUpperCase();
  if (amount <= 0 || USD_STABLE_SYMBOLS.has(upper)) {
    return amount;
  }
  if (upper === 'KES' || upper === 'CKES') {
    const kesPerUsd = await ExchangeRateService.getUSDtoKESRate();
    if (!Number.isFinite(kesPerUsd) || kesPerUsd <= 0) {
      throw new Error(`Invalid KES/USD rate (${kesPerUsd})`);
    }
    return amount / kesPerUsd;
  }
  const price = await priceOracle.getPrice(upper);
  if (!price || !Number.isFinite(price.priceUsd) || price.priceUsd <= 0) {
    throw new Error(`Unable to resolve USD value for currency "${upper}"`);
  }
  return amount * price.priceUsd;
}

async function resolveUserSecurityOverrides(req: PINProtectedRequest): Promise<{
  thresholdUsd?: number;
  requireTwoFactor: boolean;
}> {
  const userId = getRequestUserId(req) ?? req.walletSession?.userId;
  const walletId = req.walletSession?.walletId;

  let rawThreshold: number | undefined;
  let thresholdCurrency = 'USD';
  let requireTwoFactor = false;

  if (walletId) {
    const [sec] = await db
      .select({
        requiresApprovalAboveThreshold: walletSecuritySettings.requiresApprovalAboveThreshold,
        approvalThreshold: walletSecuritySettings.approvalThreshold,
        twoFactorEnabled: walletSecuritySettings.twoFactorEnabled,
      })
      .from(walletSecuritySettings)
      .where(eq(walletSecuritySettings.walletId, walletId))
      .limit(1);
    if (sec) {
      if (sec.twoFactorEnabled) requireTwoFactor = true;
      if (sec.requiresApprovalAboveThreshold && sec.approvalThreshold !== null) {
        const parsed = Number(sec.approvalThreshold);
        if (Number.isFinite(parsed) && parsed > 0) rawThreshold = parsed;
      }
    }
  } else if (userId) {
    const [primaryWallet] = await db
      .select({
        requiresApprovalAboveThreshold: walletSecuritySettings.requiresApprovalAboveThreshold,
        approvalThreshold: walletSecuritySettings.approvalThreshold,
        twoFactorEnabled: walletSecuritySettings.twoFactorEnabled,
      })
      .from(wallets)
      .innerJoin(walletSecuritySettings, eq(walletSecuritySettings.walletId, wallets.id))
      .where(and(eq(wallets.userId, userId), eq(wallets.isActive, true)))
      .limit(1);
    if (primaryWallet) {
      if (primaryWallet.twoFactorEnabled) requireTwoFactor = true;
      if (primaryWallet.requiresApprovalAboveThreshold && primaryWallet.approvalThreshold !== null) {
        const parsed = Number(primaryWallet.approvalThreshold);
        if (Number.isFinite(parsed) && parsed > 0) rawThreshold = parsed;
      }
    }
  }

  // Also check accountSettings.metadata.transactionSecurity for user currency (e.g. KES)
  if (userId) {
    const [acctSettings] = await db
      .select({ metadata: accountSettings.metadata })
      .from(accounts)
      .innerJoin(accountSettings, eq(accountSettings.accountId, accounts.id))
      .where(eq(accounts.userId, userId))
      .limit(1);
    if (acctSettings?.metadata) {
      try {
        const parsedMeta = JSON.parse(acctSettings.metadata);
        const sec = parsedMeta?.transactionSecurity;
        if (sec?.requireTwoFactorForLargeTransactions) requireTwoFactor = true;
        if (sec?.largeTransactionCurrency) thresholdCurrency = String(sec.largeTransactionCurrency).toUpperCase();
        if (rawThreshold === undefined && Number.isFinite(Number(sec?.largeTransactionThreshold)) && Number(sec.largeTransactionThreshold) > 0) {
          rawThreshold = Number(sec.largeTransactionThreshold);
        }
      } catch {
        // Ignore malformed metadata JSON
      }
    }
  }

  if (rawThreshold === undefined) {
    return { requireTwoFactor };
  }

  const thresholdUsd = await convertToUsd(rawThreshold, thresholdCurrency);
  return { thresholdUsd, requireTwoFactor };
}

function isSessionFresh(req: PINProtectedRequest): boolean {
  if (!req.walletSession?.valid) return false;
  const maxAgeMs = Number(process.env.PIN_LARGE_TRANSFER_MAX_AGE_MS) || 5 * 60 * 1000;
  const verifiedAt = req.walletSession.connectedAt ?? req.walletSession.lastAccessedAt;
  if (!verifiedAt) return false;
  const parsed = verifiedAt instanceof Date ? verifiedAt : new Date(verifiedAt as string | number);
  if (Number.isNaN(parsed.getTime())) return false;
  return Date.now() - parsed.getTime() <= maxAgeMs;
}

function evaluateSessionAndRespond(
  req: PINProtectedRequest,
  res: Response,
  next: NextFunction,
  amountUsd: number,
  thresholdUsd: number,
  requireTwoFactor: boolean
) {
  if (amountUsd > thresholdUsd) {
    if (!req.walletSession?.valid) {
      return res.status(401).json({
        success: false,
        error: `Large transfers (>$${thresholdUsd.toFixed(2)}) require PIN verification`,
        code: 'PIN_REQUIRED_FOR_AMOUNT',
        amount: amountUsd,
        amountUsd,
        threshold: thresholdUsd,
      });
    }

    logger.info(`Large PIN-verified transaction: $${amountUsd.toFixed(2)}`, {
      userId: req.walletSession.userId,
      walletId: req.walletSession.walletId,
    });

    if (!isSessionFresh(req)) {
      return res.status(401).json({
        success: false,
        error: `Large transfers (>$${thresholdUsd.toFixed(2)}) require recent PIN verification`,
        code: 'PIN_REVERIFICATION_REQUIRED',
        amount: amountUsd,
        amountUsd,
        threshold: thresholdUsd,
      });
    }

    if (requireTwoFactor) {
      const twoFactorToken =
        (req.headers['x-2fa-token'] as string | undefined) ||
        (req.body?.twoFactorCode as string | undefined) ||
        (req.body?.twoFactorToken as string | undefined);
      if (!twoFactorToken || !twoFactorToken.trim()) {
        return res.status(403).json({
          success: false,
          error: `Large transfers (>$${thresholdUsd.toFixed(2)}) require 2FA verification`,
          code: 'TWO_FACTOR_REQUIRED',
          amountUsd,
          threshold: thresholdUsd,
        });
      }
    }
  }

  return next();
}

/**
 * Middleware to check if operation requires fresh PIN (and optional 2FA) based on USD-normalized amount.
 * Normalizes KES/cKES and crypto tokens (ETH/SOL/TRX/CELO/etc.) to USD via ExchangeRateService & priceOracle,
 * and honors stricter per-user largeTransactionThreshold / approvalThreshold overrides from DB.
 */
export function checkAmountThreshold(thresholdUsdOrOptions?: string | number | AmountThresholdOptions) {
  const opts: AmountThresholdOptions =
    typeof thresholdUsdOrOptions === 'object' && thresholdUsdOrOptions !== null
      ? thresholdUsdOrOptions
      : { defaultThresholdUsd: thresholdUsdOrOptions };

  const routeThresholdUsd = Number.isFinite(Number(opts.defaultThresholdUsd))
    ? Number(opts.defaultThresholdUsd)
    : Number.isFinite(Number(process.env.PIN_REQUIRED_THRESHOLD))
      ? Number(process.env.PIN_REQUIRED_THRESHOLD)
      : 10000; // $10,000 default
  const defaultCurrency = (opts.defaultCurrency || 'USD').toUpperCase();

  return (req: PINProtectedRequest, res: Response, next: NextFunction) => {
    try {
      const rawAmount = req.body?.amount;
      const amount = rawAmount === undefined || rawAmount === null || rawAmount === ''
        ? 0
        : Number(rawAmount);

      if (!Number.isFinite(amount)) {
        logger.warn('Malformed transaction amount rejected by PIN threshold guard', { amount: rawAmount, threshold: routeThresholdUsd });
        return res.status(400).json({
          success: false,
          error: 'Invalid amount provided.',
          code: 'INVALID_AMOUNT',
        });
      }

      const explicitUsd = req.body?.estimatedUsdValue ?? req.body?.amountUsd;
      const hasExplicitUsd = explicitUsd !== undefined && explicitUsd !== null && Number.isFinite(Number(explicitUsd));
      const currency = extractRequestCurrency(req, defaultCurrency);
      const isDirectUsd = hasExplicitUsd || USD_STABLE_SYMBOLS.has(currency);
      const hasIdentityForDb = Boolean(getRequestUserId(req) ?? req.walletSession?.userId);

      // Synchronous fast path when value is already USD and either no DB user override lookup
      // is needed OR the request already exceeds the route threshold with a missing/stale PIN session.
      const directUsd = hasExplicitUsd ? Number(explicitUsd) : amount;
      if (isDirectUsd && (!hasIdentityForDb || (directUsd > routeThresholdUsd && !isSessionFresh(req)))) {
        return evaluateSessionAndRespond(req, res, next, directUsd, routeThresholdUsd, false);
      }

      void (async () => {
        try {
          const [amountUsd, userOverrides] = await Promise.all([
            hasExplicitUsd ? Promise.resolve(Number(explicitUsd)) : convertToUsd(amount, currency),
            hasIdentityForDb
              ? resolveUserSecurityOverrides(req).catch((err) => {
                  logger.warn('Failed to load user PIN threshold overrides; using route default', {
                    error: err instanceof Error ? err.message : String(err),
                  });
                  return { requireTwoFactor: false } as { thresholdUsd?: number; requireTwoFactor: boolean };
                })
              : Promise.resolve({ requireTwoFactor: false } as { thresholdUsd?: number; requireTwoFactor: boolean }),
          ]);

          const effectiveThresholdUsd =
            userOverrides.thresholdUsd !== undefined && userOverrides.thresholdUsd > 0
              ? Math.min(routeThresholdUsd, userOverrides.thresholdUsd)
              : routeThresholdUsd;

          return evaluateSessionAndRespond(
            req,
            res,
            next,
            amountUsd,
            effectiveThresholdUsd,
            userOverrides.requireTwoFactor,
          );
        } catch (asyncErr) {
          logger.error('USD normalization failed in PIN amount threshold guard', {
            currency,
            amount,
            error: asyncErr instanceof Error ? asyncErr.message : String(asyncErr),
          });
          return res.status(503).json({
            success: false,
            error: 'Unable to determine USD equivalent for transfer threshold verification.',
            code: 'PRICE_UNAVAILABLE',
          });
        }
      })();
    } catch (error) {
      logger.error('Amount threshold check error:', error);
      return res.status(500).json({
        success: false,
        error: 'PIN amount validation failed',
        code: 'PIN_VALIDATION_ERROR',
      });
    }
  };
}
