import type { Request, Response, NextFunction } from 'express';

/**
 * Gate for routes that spend from a platform-held wallet (bridge and swap executors).
 * Being signed in does not authorise spending platform funds, and these routes take
 * their amounts, tokens and recipients from the request. They stay closed unless an
 * operator deliberately sets SERVER_WALLET_EXECUTION_ENABLED=true, which should only
 * happen once a model exists that ties each call to funds the caller owns.
 */
export function serverWalletExecutionGate(_req: Request, res: Response, next: NextFunction) {
  if (process.env.SERVER_WALLET_EXECUTION_ENABLED === 'true') return next();
  return res.status(403).json({
    success: false,
    code: 'ROUTE_DISABLED',
    error: 'This execution endpoint is not available.',
  });
}
