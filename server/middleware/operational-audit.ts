/**
 * ⚠️ DEPRECATED - Operational Audit Middleware
 * 
 * This middleware has been consolidated into the unified AuditService (Phase 4)
 * 
 * MIGRATION GUIDE:
 * Old pattern (middleware-based):
 *   app.use(auditLoggerCaptureRequest)
 *   app.use(auditLoggerRecordResponse)
 * 
 * New pattern (service-based):
 *   import { auditService } from '../core/consolidation/AuditServiceConsolidation'
 *   auditService.logOperational({
 *     action: 'API_REQUEST',
 *     resource: req.path,
 *     details: { method, statusCode, duration }
 *   })
 * 
 * Benefits of consolidation:
 *   - Unified audit log storage
 *   - Automatic sensitive field redaction
 *   - Better correlation with system events
 *   - Single source of truth for compliance
 * 
 * This middleware will be removed in v2.0. Please migrate to AuditService.
 * For questions: See CONSOLIDATION_INTEGRATION_GUIDE.md
 */

/**
 * Operational Audit Middleware
 * Logs all API requests and responses for operational transparency
 * Mount at the very beginning of Express middleware stack
 */

import type { Request, Response, NextFunction } from 'express';
import { getAuditLogger } from '../services/operational/audit/logger';
import { AuditActionType } from '../services/operational/types';

export interface AuditableRequest extends Request {
  auditStartTime?: number;
  auditRequestBody?: any;
  auditResponseBody?: any;
}

/**
 * Middleware to capture request start time and body
 */
export function auditLoggerCaptureRequest(req: AuditableRequest, res: Response, next: NextFunction) {
  req.auditStartTime = Date.now();

  // Capture request body (for POST/PUT/PATCH)
  if (req.body && ['POST', 'PUT', 'PATCH'].includes(req.method)) {
    // Clone sensitive fields for audit (never log full secrets)
    const auditBody = { ...req.body };
    if (auditBody.password) auditBody.password = '[REDACTED]';
    if (auditBody.secret) auditBody.secret = '[REDACTED]';
    if (auditBody.apiKey) auditBody.apiKey = '[REDACTED]';
    if (auditBody.token) auditBody.token = '[REDACTED]';

    req.auditRequestBody = auditBody;
  }

  // Intercept response.json to capture response body
  const originalJson = res.json.bind(res);
  res.json = function (body: any) {
    req.auditResponseBody = body;
    return originalJson(body);
  };

  next();
}

/**
 * Middleware to log completed request to audit trail
 * Should be mounted after request processing
 */
export function auditLoggerRecordResponse(req: AuditableRequest, res: Response, next: NextFunction) {
  const shouldLog =
    req.path.includes('/api/admin/') ||
    req.method !== 'GET' ||
    req.query.audit === 'true';

  if (!shouldLog) {
    return next();
  }

  res.once('finish', () => {
    try {
      const auditLogger = getAuditLogger();
      const duration = req.auditStartTime ? Date.now() - req.auditStartTime : 0;
      const actorId = (req as any).user?.id;
      const actor = actorId || 'anonymous';
      const statusCode = res.statusCode;
      const isAuthenticationRequest = req.path.startsWith('/api/auth/');
      const isRejectedUnauthenticatedRequest =
        !actorId && (statusCode === 401 || statusCode === 403);

      let actionDescription = `${req.method} ${req.path}`;
      if (isAuthenticationRequest) {
        actionDescription = `AUTHENTICATION: ${actionDescription}`;
      } else if (isRejectedUnauthenticatedRequest) {
        actionDescription = `UNAUTHENTICATED_REQUEST: ${actionDescription}`;
      } else if (req.path.includes('/admin/')) {
        if (req.method === 'GET') actionDescription = `ADMIN_GET: ${req.path}`;
        if (req.method === 'POST') actionDescription = `ADMIN_CREATE: ${req.path}`;
        if (req.method === 'PUT') actionDescription = `ADMIN_UPDATE: ${req.path}`;
        if (req.method === 'DELETE') actionDescription = `ADMIN_DELETE: ${req.path}`;
      }

      const action = isAuthenticationRequest || isRejectedUnauthenticatedRequest
        ? AuditActionType.AUTHENTICATION
        : AuditActionType.CONFIG_CHANGED;
      const newState = statusCode < 400
        ? req.auditResponseBody
        : { error: req.auditResponseBody?.error || 'Unknown error', statusCode };

      void auditLogger.logEvent(
        action,
        actor,
        undefined,
        req.path,
        req.auditRequestBody,
        newState,
        statusCode < 400 ? actionDescription : `${actionDescription} - FAILED`,
        {
          method: req.method,
          path: req.path,
          statusCode,
          duration,
          remoteAddr: req.ip,
        }
      ).catch((error) => {
        console.error('[AuditLogger] Error recording response:', error);
      });
    } catch (error) {
      console.error('[AuditLogger] Error recording response:', error);
    }
  });

  next();
}

/**
 * Comprehensive audit middleware setup
 * Use this to set up both capture and recording
 */
export function setupOperationalAuditLogging(app: any) {
  // Setup capture on request entry
  app.use(auditLoggerCaptureRequest);

  // Setup recording on response (after all routes)
  app.use(auditLoggerRecordResponse);
}

export default setupOperationalAuditLogging;
