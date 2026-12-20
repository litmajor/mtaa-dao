import type { RequestHandler } from 'express';

/**
 * Simulation quarantine guard.
 *
 * Simulated or mock financial endpoints MUST return 501 NOT_IMPLEMENTED in
 * production and staging. Local development may opt in only when
 * NODE_ENV !== 'production' AND FEATURE_ALLOW_SIMULATION === 'true'.
 */
export function isSimulationAllowed(): boolean {
  return process.env.NODE_ENV !== 'production' && process.env.FEATURE_ALLOW_SIMULATION === 'true';
}

export function requireSimulationEnabled(featureName: string): RequestHandler {
  return (_req, res, next) => {
    if (!isSimulationAllowed()) {
      return res.status(501).json({
        success: false,
        code: 'SIMULATION_QUARANTINED',
        error: `${featureName} is disabled in this environment pending real settlement integration.`,
      });
    }
    next();
  };
}
