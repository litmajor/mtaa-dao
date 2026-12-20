import { Router, type Request, type Response } from 'express';
import { isAuthenticated, getAuthenticatedUserId } from '../../../auth';
import { ApiResponse } from '../../../utils/apiResponse';
import { logger } from '../../../utils/logger';
import { yukiTelegramService } from '../../../services/yukiTelegramService';

const router = Router();

/**
 * POST /v1/yuki/telegram/webhook
 * Receives Telegram Bot API updates. Verifies X-Telegram-Bot-Api-Secret-Token when configured.
 */
router.post('/webhook', async (req: Request, res: Response) => {
  try {
    const expectedSecret = process.env.TELEGRAM_WEBHOOK_SECRET?.trim();
    if (expectedSecret) {
      const provided = req.headers['x-telegram-bot-api-secret-token'];
      if (provided !== expectedSecret) {
        return res.status(401).json({ ok: false, error: 'Invalid Telegram webhook secret' });
      }
    }

    const result = await yukiTelegramService.handleWebhookUpdate(req.body);
    return res.json({ ok: true, handled: result.handled });
  } catch (error) {
    logger.error('[YUKI][TELEGRAM] Webhook error', { error });
    return res.status(500).json({ ok: false, error: 'Webhook processing failed' });
  }
});

/**
 * GET /v1/yuki/telegram/status
 */
router.get('/status', isAuthenticated, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);
    if (!userId) return res.status(401).json(ApiResponse.error('Authentication required'));
    const status = await yukiTelegramService.getLinkStatus(userId);
    return res.json(ApiResponse.success(status));
  } catch (error) {
    logger.error('[YUKI][TELEGRAM] Status failed', { error });
    return res.status(500).json(ApiResponse.error('Failed to get Telegram status'));
  }
});

/**
 * POST /v1/yuki/telegram/link-code
 * Generates a 10-minute one-time /link CODE for secure Telegram account binding.
 */
router.post('/link-code', isAuthenticated, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);
    if (!userId) return res.status(401).json(ApiResponse.error('Authentication required'));
    const data = await yukiTelegramService.createLinkCode(userId);
    return res.json(ApiResponse.success(data));
  } catch (error) {
    logger.error('[YUKI][TELEGRAM] Link code generation failed', { error });
    return res.status(500).json(ApiResponse.error('Failed to generate Telegram link code'));
  }
});

/**
 * DELETE /v1/yuki/telegram/unlink
 */
router.delete('/unlink', isAuthenticated, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);
    if (!userId) return res.status(401).json(ApiResponse.error('Authentication required'));
    await yukiTelegramService.unlink(userId);
    return res.json(ApiResponse.success({ linked: false }));
  } catch (error) {
    logger.error('[YUKI][TELEGRAM] Unlink failed', { error });
    return res.status(500).json(ApiResponse.error('Failed to unlink Telegram'));
  }
});

export default router;
