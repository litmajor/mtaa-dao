import type { Request, Response, NextFunction } from 'express';

/**
 * Platform-wallet execution is retired. MtaaDAO orchestrates: it prepares, verifies and
 * reconciles, and the person whose money moves signs from their own wallet. Routes that
 * sent bridge or swap transactions from a platform-held key take their amounts, tokens
 * and recipients from the request, so no flag re-opens them. Non-custodial replacements
 * (the platform prepares an unsigned transaction, the user signs, the backend verifies
 * the receipt) belong on new routes.
 */
export function serverWalletExecutionGate(_req: Request, res: Response, _next: NextFunction) {
  return res.status(403).json({
    success: false,
    code: 'ROUTE_DISABLED',
    error: 'Platform-signed execution is not available. Transactions are signed from your own wallet.',
    message: 'Platform-signed execution is not available. Transactions are signed from your own wallet.',
  });
}
