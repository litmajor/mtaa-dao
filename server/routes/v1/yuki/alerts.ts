import { Router, type Request, type Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { authenticateToken } from '../../../middleware/auth';
import { getAuthenticatedUserId } from '../../../auth';
import { pool } from '../../../db';
import { ApiResponse } from '../../../utils/apiResponse';
import { logger } from '../../../utils/logger';
import { notificationService } from '../../../notificationService';

const router = Router();

let alertsTableReady = false;

async function ensureAlertsTable(): Promise<void> {
  if (alertsTableReady) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS yuki_alerts (
      id UUID PRIMARY KEY,
      user_id VARCHAR NOT NULL,
      symbol VARCHAR(50) NOT NULL,
      type VARCHAR(50) NOT NULL,
      message TEXT NOT NULL DEFAULT '',
      threshold NUMERIC,
      metadata JSONB DEFAULT '{}'::jsonb,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_yuki_alerts_user_id ON yuki_alerts(user_id);`);
  alertsTableReady = true;
}

export async function fanOutYukiAlert(alert: Record<string, any>, userId: string) {
  try {
    const alertType = String(alert.type || '').toLowerCase();
    const isHighPriority =
      alert.severity === 'critical' ||
      ['liquidation', 'risk', 'margin_call', 'price_alert'].includes(alertType);

    await notificationService.createNotification({
      userId,
      type: 'yuki_alert',
      title: `YUKI alert: ${alert.type || 'notification'}`,
      message: alert.message || 'YUKI alert received',
      priority: isHighPriority ? 'high' : 'medium',
      metadata: {
        source: 'yuki',
        yukiAlertId: alert.id,
        symbol: alert.symbol,
        threshold: alert.threshold ?? null,
        ...alert.metadata,
      },
    });
  } catch (error) {
    logger.warn('[YUKI][ALERTS] Failed to fan out alert to notification service', {
      error,
      alertId: alert.id,
    });
  }
}

router.use(authenticateToken as any);

/**
 * GET /v1/yuki/alerts
 * Optional query: symbol
 */
router.get('/', async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);
    if (!userId) return res.status(401).json(ApiResponse.error('Authentication required'));

    await ensureAlertsTable();
    const symbol = req.query.symbol ? String(req.query.symbol) : undefined;
    const result = symbol
      ? await pool.query(
          `SELECT id, user_id, symbol, type, message, threshold, metadata, created_at
           FROM yuki_alerts
           WHERE user_id = $1 AND symbol = $2
           ORDER BY created_at DESC`,
          [userId, symbol]
        )
      : await pool.query(
          `SELECT id, user_id, symbol, type, message, threshold, metadata, created_at
           FROM yuki_alerts
           WHERE user_id = $1
           ORDER BY created_at DESC`,
          [userId]
        );

    const list = result.rows.map((r: any) => ({
      id: r.id,
      symbol: r.symbol,
      type: r.type,
      message: r.message,
      threshold: r.threshold !== null && r.threshold !== undefined ? Number(r.threshold) : null,
      metadata: r.metadata ?? null,
      createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at,
      createdBy: r.user_id,
    }));

    res.json(ApiResponse.success(list).addMeta({ total: list.length, timestamp: Date.now() }));
  } catch (error) {
    logger.error('[YUKI][ALERTS] Failed to list alerts', { error });
    res.status(500).json(ApiResponse.error('Failed to list alerts'));
  }
});

/**
 * POST /v1/yuki/alerts
 * Body: { symbol, type, message, threshold?, metadata? }
 */
router.post('/', async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);
    if (!userId) return res.status(401).json(ApiResponse.error('Authentication required'));

    const { symbol, type, message, threshold, metadata } = req.body;
    if (!symbol || !type) {
      return res.status(400).json(ApiResponse.error('symbol and type are required'));
    }

    await ensureAlertsTable();
    const id = uuidv4();
    const inserted = await pool.query(
      `INSERT INTO yuki_alerts (id, user_id, symbol, type, message, threshold, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, user_id, symbol, type, message, threshold, metadata, created_at`,
      [id, userId, String(symbol), String(type), String(message || ''), threshold ?? null, JSON.stringify(metadata ?? {})]
    );

    const row = inserted.rows[0] || {
      id,
      user_id: userId,
      symbol,
      type,
      message: message || '',
      threshold: threshold ?? null,
      metadata: metadata ?? null,
      created_at: new Date().toISOString(),
    };

    const alert = {
      id: row.id,
      symbol: row.symbol,
      type: row.type,
      message: row.message,
      threshold: row.threshold ?? null,
      metadata: row.metadata ?? null,
      createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
      createdBy: row.user_id,
    };

    await fanOutYukiAlert(alert, userId);
    res.json(ApiResponse.success(alert));
  } catch (error) {
    logger.error('[YUKI][ALERTS] Failed to create alert', { error });
    res.status(500).json(ApiResponse.error('Failed to create alert'));
  }
});

/**
 * DELETE /v1/yuki/alerts/:id
 */
router.delete('/:id', async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);
    if (!userId) return res.status(401).json(ApiResponse.error('Authentication required'));

    await ensureAlertsTable();
    const { id } = req.params;
    const deleted = await pool.query(
      `DELETE FROM yuki_alerts WHERE id = $1 AND user_id = $2 RETURNING id`,
      [id, userId]
    );

    if (deleted.rows.length === 0) {
      return res.status(404).json(ApiResponse.error('Alert not found'));
    }

    res.json(ApiResponse.success({ id }).addMeta({ deleted: true }));
  } catch (error) {
    logger.error('[YUKI][ALERTS] Failed to delete alert', { error });
    res.status(500).json(ApiResponse.error('Failed to delete alert'));
  }
});

export default router;
