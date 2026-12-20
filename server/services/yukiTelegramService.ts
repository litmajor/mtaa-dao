import crypto from 'crypto';
import { pool } from '../db';
import { logger } from '../utils/logger';
import { sendTelegramMessage } from './telegram';
import { ccxtService } from './ccxtService';
import { cexRiskService } from './cexRiskService';
import { priceOracle } from './priceOracle';
import { futuresPositionRepository } from '../repositories/futuresPositionRepository';
import { lendingService } from './lendingService';

let telegramTablesReady = false;

async function ensureTelegramTables(): Promise<void> {
  if (telegramTablesReady) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS yuki_telegram_link_tokens (
      code VARCHAR(32) PRIMARY KEY,
      user_id VARCHAR NOT NULL,
      expires_at TIMESTAMP NOT NULL,
      used_at TIMESTAMP,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_yuki_tg_tokens_user_id ON yuki_telegram_link_tokens(user_id);`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS yuki_telegram_signals (
      id VARCHAR(24) PRIMARY KEY,
      user_id VARCHAR NOT NULL,
      symbol VARCHAR(50) NOT NULL,
      side VARCHAR(10) NOT NULL,
      amount NUMERIC(30, 12) NOT NULL,
      exchange VARCHAR(40),
      source_text TEXT,
      status VARCHAR(20) NOT NULL DEFAULT 'pending',
      expires_at TIMESTAMP NOT NULL,
      executed_order_id VARCHAR(120),
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);
  telegramTablesReady = true;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export class YukiTelegramService {
  async createLinkCode(userId: string): Promise<{ code: string; expiresAt: string; botCommand: string }> {
    await ensureTelegramTables();
    const code = crypto.randomBytes(5).toString('hex').toUpperCase();
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

    await pool.query(
      `INSERT INTO yuki_telegram_link_tokens (code, user_id, expires_at)
       VALUES ($1, $2, $3)`,
      [code, userId, expiresAt]
    );

    return {
      code,
      expiresAt: expiresAt.toISOString(),
      botCommand: `/link ${code}`,
    };
  }

  async getLinkStatus(userId: string): Promise<{ linked: boolean; chatId: string | null }> {
    const res = await pool.query(`SELECT telegram_chat_id FROM users WHERE id = $1 LIMIT 1`, [userId]);
    const chatId = res.rows[0]?.telegram_chat_id ? String(res.rows[0].telegram_chat_id) : null;
    return { linked: Boolean(chatId), chatId };
  }

  async unlink(userId: string): Promise<void> {
    await pool.query(`UPDATE users SET telegram_chat_id = NULL WHERE id = $1`, [userId]);
  }

  async consumeLinkCode(code: string, chatId: string): Promise<{ linked: boolean; userId?: string; reason?: string }> {
    await ensureTelegramTables();
    const cleanCode = code.trim().toUpperCase();
    if (!cleanCode) return { linked: false, reason: 'Missing link code' };

    const claim = await pool.query(
      `UPDATE yuki_telegram_link_tokens
       SET used_at = NOW()
       WHERE code = $1 AND used_at IS NULL AND expires_at > NOW()
       RETURNING user_id`,
      [cleanCode]
    );

    if (claim.rowCount === 0) {
      return { linked: false, reason: 'Invalid or expired link code. Generate a new code in YUKI.' };
    }

    const userId = String(claim.rows[0].user_id);
    await pool.query(`UPDATE users SET telegram_chat_id = $1 WHERE id = $2`, [chatId, userId]);
    return { linked: true, userId };
  }

  async findUserByChatId(chatId: string): Promise<string | null> {
    const res = await pool.query(`SELECT id FROM users WHERE telegram_chat_id = $1 LIMIT 1`, [chatId]);
    return res.rows[0]?.id ? String(res.rows[0].id) : null;
  }

  async notifyUser(userId: string, htmlMessage: string): Promise<boolean> {
    try {
      const status = await this.getLinkStatus(userId);
      if (!status.linked || !status.chatId) return false;
      await sendTelegramMessage(status.chatId, htmlMessage);
      return true;
    } catch (error) {
      logger.warn('[YukiTelegramService] Failed sending Telegram message', { userId, error });
      return false;
    }
  }

  private async safeSend(chatId: string, html: string, replyMarkup?: Record<string, unknown>): Promise<void> {
    try {
      await sendTelegramMessage(chatId, html, replyMarkup);
    } catch (err) {
      logger.warn('[YukiTelegramService] Reply send failed', { chatId, err });
    }
  }

  async handleWebhookUpdate(update: any): Promise<{ handled: boolean; reply?: string }> {
    const callback = update?.callback_query;
    if (callback?.data && callback?.message?.chat?.id !== undefined) {
      const cbChatId = String(callback.message.chat.id);
      const userId = await this.findUserByChatId(cbChatId);
      if (!userId) return { handled: false };
      const [action, sigId] = String(callback.data).split(':');
      if (action === 'act' && sigId) return this.actOnSignal(userId, cbChatId, sigId);
      if (action === 'twap' && sigId) return this.scheduleSignalAsTwap(userId, cbChatId, sigId, 4, 30);
      if (action === 'ignore' && sigId) return this.ignoreSignal(userId, cbChatId, sigId);
    }

    const msg = update?.message;
    const text = typeof msg?.text === 'string' ? msg.text.trim() : '';
    const chatId = msg?.chat?.id !== undefined ? String(msg.chat.id) : '';
    if (!chatId || !text) return { handled: false };

    const [cmdRaw, ...args] = text.split(/\s+/);
    const cmd = cmdRaw.toLowerCase().split('@')[0];

    const reply = async (html: string) => {
      try {
        await sendTelegramMessage(chatId, html);
      } catch (err) {
        logger.warn('[YukiTelegramService] Reply send failed', { chatId, err });
      }
      return { handled: true, reply: html };
    };

    if (cmd === '/start' || cmd === '/link') {
      const code = args[0];
      if (!code) {
        return reply(
          '🔐 <b>Link your MtaaDAO YUKI account</b>\nGenerate a one-time code in YUKI → Risk/Alerts → Telegram, then send:\n<code>/link YOUR_CODE</code>'
        );
      }
      const res = await this.consumeLinkCode(code, chatId);
      if (!res.linked) {
        return reply(`❌ ${escapeHtml(res.reason || 'Link failed')}`);
      }
      return reply(
        '✅ <b>YUKI Telegram Linked!</b>\nCommands:\n• /portfolio — CEX NAV & balances\n• /positions — Open futures positions\n• /bots — Active strategy bots\n• /kill — Activate emergency kill switch\n• /resume — Resume trading'
      );
    }

    const userId = await this.findUserByChatId(chatId);
    if (!userId) {
      return reply('⚠️ This chat is not linked to a YUKI account. Generate a code in YUKI and send <code>/link CODE</code>.');
    }

    if (cmd === '/health') {
      const wallet = args[0];
      if (!wallet || !/^0x[a-fA-F0-9]{40}$/.test(wallet)) {
        return reply('Usage: <code>/health 0xYourWalletAddress</code>');
      }
      const report = await this.checkLendingHealthAndAlert(userId, wallet);
      if (report.positions.length === 0) {
        return reply(`ℹ️ No active Aave/Moola borrow positions found for <code>${escapeHtml(wallet)}</code>.`);
      }
      const lines = report.positions.map(
        (p) =>
          `• <b>${escapeHtml(p.protocol.toUpperCase())} (${escapeHtml(p.chain)})</b>: HF <b>${p.healthFactor ?? '∞'}</b> | Debt $${p.totalDebtUsd.toFixed(2)} | Collat $${p.totalCollateralUsd.toFixed(2)}`
      );
      return reply(`🩺 <b>Lending Health Factor</b>\n${lines.join('\n')}`);
    }

    if (cmd === '/kill') {
      await cexRiskService.setKillSwitch(userId, true);
      return reply('🛑 <b>EMERGENCY KILL SWITCH ACTIVATED.</b> All CEX spot, futures, TWAP, strategy, and arbitrage orders are now blocked.');
    }

    if (cmd === '/resume') {
      await cexRiskService.setKillSwitch(userId, false);
      return reply('🟢 <b>Trading Resumed.</b> CEX orders are enabled within your DB risk limits.');
    }

    if (cmd === '/portfolio') {
      const credRes = await pool.query(
        `SELECT id, exchange FROM cex_credentials WHERE user_id = $1 AND is_active = true`,
        [userId]
      );
      if (credRes.rows.length === 0) {
        return reply('📭 No active CEX credentials connected.');
      }

      const totals = new Map<string, number>();
      for (const cred of credRes.rows) {
        try {
          const bal = await ccxtService.getBalancesForCredential(String(cred.id), userId);
          for (const [asset, info] of Object.entries(bal as Record<string, any>)) {
            const total = Number(info?.total ?? 0);
            if (total > 0) totals.set(asset.toUpperCase(), (totals.get(asset.toUpperCase()) ?? 0) + total);
          }
        } catch {
          // skip failing exchange
        }
      }

      const symbols = Array.from(totals.keys());
      let nav = 0;
      const lines: string[] = [];
      if (symbols.length > 0) {
        const prices = await priceOracle.getValuationPrices(symbols).catch(() => new Map());
        for (const sym of symbols) {
          const amt = totals.get(sym) ?? 0;
          const usd = amt * Number(prices.get(sym)?.priceUsd ?? 0);
          nav += usd;
          lines.push(`• <b>${escapeHtml(sym)}</b>: ${amt.toFixed(4)} ($${usd.toFixed(2)})`);
        }
      }
      return reply(
        `💼 <b>YUKI CEX Portfolio</b>\n<b>Total NAV:</b> $${nav.toFixed(2)}\n<b>Accounts:</b> ${credRes.rows.length}\n${lines.slice(0, 10).join('\n') || 'No non-zero balances'}`
      );
    }

    if (cmd === '/positions') {
      const credRes = await pool.query(
        `SELECT id, exchange FROM cex_credentials WHERE user_id = $1 AND is_active = true`,
        [userId]
      );
      const posLines: string[] = [];
      for (const cred of credRes.rows) {
        try {
          const list = await ccxtService.fetchOpenPositionsForCredential(String(cred.id), userId);
          for (const p of list) {
            posLines.push(
              `• <b>${escapeHtml(String(p.symbol || 'UNKNOWN'))}</b> (${escapeHtml(String(cred.exchange))}) ${escapeHtml(String(p.side || ''))} size=${p.contracts ?? p.size ?? 0} PnL=$${Number(p.unrealizedPnl ?? 0).toFixed(2)}`
            );
          }
        } catch {
          // skip
        }
      }
      return reply(
        posLines.length > 0
          ? `📊 <b>Open Futures Positions</b>\n${posLines.slice(0, 10).join('\n')}`
          : '📊 No open futures positions.'
      );
    }

    if (cmd === '/bots') {
      const res = await pool.query(
        `SELECT se.id, s.name, se.status, se.deployment_config
         FROM strategy_executions se
         JOIN strategies s ON s.id = se.strategy_id
         WHERE se.user_id = $1 AND se.status IN ('active', 'paused')
         ORDER BY se.created_at DESC LIMIT 10`,
        [userId]
      );
      if (res.rows.length === 0) {
        return reply('🤖 No active or paused strategy bots.');
      }
      const lines = res.rows.map((r: any) => {
        const cfg = typeof r.deployment_config === 'string' ? JSON.parse(r.deployment_config) : (r.deployment_config || {});
        return `• <b>${escapeHtml(String(r.name))}</b> (${escapeHtml(String(r.status))}) — ${escapeHtml(String(cfg.tradingPair || ''))}\n  ID: <code>${escapeHtml(String(r.id))}</code>`;
      });
      return reply(`🤖 <b>YUKI Strategy Bots</b>\n${lines.join('\n')}\nUse <code>/pause BOT_ID</code> to pause.`);
    }

    if (cmd === '/pause') {
      const execId = args[0];
      if (!execId) return reply('Usage: <code>/pause &lt;executionId&gt;</code>');
      const upd = await pool.query(
        `UPDATE strategy_executions SET status = 'paused' WHERE id = $1 AND user_id = $2 AND status = 'active' RETURNING id`,
        [execId, userId]
      );
      if (upd.rowCount === 0) return reply('❌ Active bot execution not found.');
      return reply(`⏸️ Bot <code>${escapeHtml(execId)}</code> paused.`);
    }

    if (cmd === '/close') {
      const posId = args[0];
      const confirm = args[1]?.toLowerCase() === 'confirm';
      if (!posId) return reply('Usage: <code>/close &lt;positionId&gt; confirm</code>');
      if (!confirm) {
        return reply(`⚠️ Confirm closing position <code>${escapeHtml(posId)}</code> by sending:\n<code>/close ${escapeHtml(posId)} confirm</code>`);
      }

      const pos = await futuresPositionRepository.getPositionById(posId, userId);
      if (!pos || pos.closed_at) {
        return reply('❌ Open tracked futures position not found.');
      }
      const closeSide = pos.side === 'long' ? 'sell' : 'buy';
      const order = await ccxtService.placeMarketOrderForCredential(
        pos.credential_id,
        userId,
        pos.symbol,
        closeSide,
        Number(pos.contracts),
        `tg-close:${posId}`
      );
      const exitPrice = Number(order.average || pos.entry_price);
      const direction = pos.side === 'long' ? 1 : -1;
      const realizedPnl = (exitPrice - Number(pos.entry_price)) * Number(pos.contracts) * direction - Number(order.fee || 0);
      await futuresPositionRepository.closePosition(posId, userId, realizedPnl);
      return reply(`✅ Closed <b>${escapeHtml(pos.symbol)}</b> (${pos.side}). Realized PnL: $${realizedPnl.toFixed(2)}`);
    }

    // Signal ingestion: "SIGNAL BUY CELO/USDC 10 [binance]" or "/signal buy CELO/USDC 10 [binance]"
    if (cmd === '/signal' || text.toUpperCase().startsWith('SIGNAL ')) {
      const parts = text.toUpperCase().startsWith('SIGNAL ') ? text.trim().split(/\s+/).slice(1) : args;
      const side = parts[0]?.toLowerCase();
      const symbol = parts[1]?.toUpperCase();
      const amount = Number(parts[2]);
      const exchange = parts[3]?.toLowerCase();

      if (!['buy', 'sell'].includes(side || '') || !symbol || !Number.isFinite(amount) || amount <= 0) {
        return reply('Usage: <code>SIGNAL BUY CELO/USDC 10 [exchange]</code>');
      }

      await ensureTelegramTables();
      const sigId = crypto.randomBytes(4).toString('hex').toUpperCase();
      const expiresAt = new Date(Date.now() + 5 * 60 * 1000);
      await pool.query(
        `INSERT INTO yuki_telegram_signals (id, user_id, symbol, side, amount, exchange, source_text, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [sigId, userId, symbol, side, amount, exchange || null, text, expiresAt]
      );

      const html = `📡 <b>Signal Queued (${escapeHtml(sigId)})</b>\n<b>${escapeHtml(side.toUpperCase())} ${amount} ${escapeHtml(symbol)}</b>${exchange ? ` on <b>${escapeHtml(exchange)}</b>` : ''}\n\nAct on this signal (risk-gated):\n• <code>/act ${escapeHtml(sigId)}</code> — Market execute now\n• <code>/twap ${escapeHtml(sigId)} 4 30</code> — Split into 4 TWAP slices over 30m\n• <code>/ignore ${escapeHtml(sigId)}</code> — Dismiss`;
      await this.safeSend(chatId, html, {
        inline_keyboard: [
          [
            { text: '⚡ Execute Now', callback_data: `act:${sigId}` },
            { text: '⏱️ TWAP (4x30m)', callback_data: `twap:${sigId}` },
            { text: '✖ Ignore', callback_data: `ignore:${sigId}` },
          ],
        ],
      });
      return { handled: true, reply: html };
    }

    if (cmd === '/act') {
      const sigId = args[0]?.toUpperCase();
      if (!sigId) return reply('Usage: <code>/act &lt;signalId&gt;</code>');
      return this.actOnSignal(userId, chatId, sigId);
    }

    if (cmd === '/twap') {
      const sigId = args[0]?.toUpperCase();
      const chunks = Math.min(Math.max(parseInt(args[1] || '4', 10) || 4, 1), 100);
      const minutes = Math.min(Math.max(parseInt(args[2] || '30', 10) || 30, 1), 1440);
      if (!sigId) return reply('Usage: <code>/twap &lt;signalId&gt; [chunks] [minutes]</code>');
      return this.scheduleSignalAsTwap(userId, chatId, sigId, chunks, minutes);
    }

    if (cmd === '/ignore') {
      const sigId = args[0]?.toUpperCase();
      if (!sigId) return reply('Usage: <code>/ignore &lt;signalId&gt;</code>');
      return this.ignoreSignal(userId, chatId, sigId);
    }

    return reply(
      '🤖 <b>YUKI Commands</b>\n• /portfolio\n• /positions\n• /bots\n• /pause &lt;botId&gt;\n• /close &lt;positionId&gt; confirm\n• SIGNAL BUY CELO/USDC 10\n• /act &lt;signalId&gt;\n• /twap &lt;signalId&gt; [chunks] [mins]\n• /kill\n• /resume'
    );
  }

  private async actOnSignal(userId: string, chatId: string, sigId: string): Promise<{ handled: boolean; reply: string }> {
    await ensureTelegramTables();
    const claim = await pool.query(
      `UPDATE yuki_telegram_signals
       SET status = 'executed'
       WHERE id = $1 AND user_id = $2 AND status = 'pending' AND expires_at > NOW()
       RETURNING *`,
      [sigId, userId]
    );
    if (claim.rowCount === 0) {
      const msg = '❌ Signal not found, already acted upon, or expired.';
      await this.safeSend(chatId, msg);
      return { handled: true, reply: msg };
    }

    const sig = claim.rows[0];
    const amount = Number(sig.amount);
    const credRes = sig.exchange
      ? await pool.query(
          `SELECT id, exchange FROM cex_credentials WHERE user_id = $1 AND LOWER(exchange) = LOWER($2) AND is_active = true LIMIT 1`,
          [userId, sig.exchange]
        )
      : await pool.query(
          `SELECT id, exchange FROM cex_credentials WHERE user_id = $1 AND is_active = true ORDER BY created_at DESC LIMIT 1`,
          [userId]
        );

    if (credRes.rows.length === 0) {
      const msg = '❌ No active CEX credential found for this signal.';
      await this.safeSend(chatId, msg);
      return { handled: true, reply: msg };
    }

    const credentialId = String(credRes.rows[0].id);
    await cexRiskService.enforceOrderRisk({ userId, symbol: sig.symbol, amount });
    const order = await ccxtService.placeMarketOrderForCredential(
      credentialId,
      userId,
      sig.symbol,
      sig.side,
      amount,
      `tg-sig:${sigId}`
    );

    await pool.query(`UPDATE yuki_telegram_signals SET executed_order_id = $1 WHERE id = $2`, [order.orderId, sigId]);
    const okMsg = `✅ Executed signal <code>${escapeHtml(sigId)}</code>: ${escapeHtml(String(sig.side).toUpperCase())} ${amount} ${escapeHtml(sig.symbol)} (Order <code>${escapeHtml(String(order.orderId))}</code>)`;
    await this.safeSend(chatId, okMsg);
    return { handled: true, reply: okMsg };
  }

  private async scheduleSignalAsTwap(
    userId: string,
    chatId: string,
    sigId: string,
    chunks: number,
    durationMinutes: number
  ): Promise<{ handled: boolean; reply: string }> {
    await ensureTelegramTables();
    const claim = await pool.query(
      `UPDATE yuki_telegram_signals
       SET status = 'scheduled_twap'
       WHERE id = $1 AND user_id = $2 AND status = 'pending' AND expires_at > NOW()
       RETURNING *`,
      [sigId, userId]
    );
    if (claim.rowCount === 0) {
      const msg = '❌ Signal not found, already acted upon, or expired.';
      await this.safeSend(chatId, msg);
      return { handled: true, reply: msg };
    }

    const sig = claim.rows[0];
    const chunkAmount = Number(sig.amount) / chunks;
    const intervalMin = durationMinutes / chunks;
    const parentId = crypto.randomUUID();

    for (let i = 0; i < chunks; i++) {
      const executeAt = new Date(Date.now() + i * intervalMin * 60 * 1000);
      await pool.query(
        `INSERT INTO yuki_algo_jobs (user_id, parent_id, strategy, order_type, symbol, side, amount, execute_at, status, metadata)
         VALUES ($1, $2, 'twap', 'twap-chunk', $3, $4, $5, $6, 'scheduled', $7)`,
        [
          userId,
          parentId,
          sig.symbol,
          sig.side,
          chunkAmount,
          executeAt,
          JSON.stringify({ source: 'telegram_signal', signalId: sigId, exchange: sig.exchange || undefined }),
        ]
      );
    }

    const okMsg = `⏱️ Scheduled TWAP for signal <code>${escapeHtml(sigId)}</code>: ${chunks} slices of ${chunkAmount.toFixed(4)} ${escapeHtml(sig.symbol)} over ${durationMinutes}m.`;
    await this.safeSend(chatId, okMsg);
    return { handled: true, reply: okMsg };
  }

  private async ignoreSignal(userId: string, chatId: string, sigId: string): Promise<{ handled: boolean; reply: string }> {
    await ensureTelegramTables();
    await pool.query(
      `UPDATE yuki_telegram_signals SET status = 'ignored' WHERE id = $1 AND user_id = $2 AND status = 'pending'`,
      [sigId, userId]
    );
    const msg = `✖ Signal <code>${escapeHtml(sigId)}</code> dismissed.`;
    await this.safeSend(chatId, msg);
    return { handled: true, reply: msg };
  }

  async checkLendingHealthAndAlert(
    userId: string,
    walletAddress: string,
    warningThreshold = 1.35,
    criticalThreshold = 1.15
  ): Promise<{
    walletAddress: string;
    alertsSent: number;
    lowestHealthFactor: number | null;
    positions: Array<{
      chain: string;
      protocol: 'aave' | 'moola';
      healthFactor: number | null;
      totalDebtUsd: number;
      totalCollateralUsd: number;
      severity: 'healthy' | 'warning' | 'critical';
    }>;
  }> {
    const summary = await lendingService.getUserPositions(walletAddress);
    const positions: Array<{
      chain: string;
      protocol: 'aave' | 'moola';
      healthFactor: number | null;
      totalDebtUsd: number;
      totalCollateralUsd: number;
      severity: 'healthy' | 'warning' | 'critical';
    }> = [];

    for (const pos of summary.aave || []) {
      const totalDebtUsd = Number(pos.totalDebtUsd ?? pos.totalDebtBase ?? 0);
      const totalCollateralUsd = Number(pos.totalCollateralUsd ?? pos.totalCollateralBase ?? 0);
      const hf = typeof pos.healthFactor === 'number' && Number.isFinite(pos.healthFactor) ? pos.healthFactor : null;
      const severity: 'healthy' | 'warning' | 'critical' =
        totalDebtUsd > 0 && hf !== null
          ? hf <= criticalThreshold
            ? 'critical'
            : hf <= warningThreshold
            ? 'warning'
            : 'healthy'
          : 'healthy';
      positions.push({
        chain: String(pos.chain || 'ethereum'),
        protocol: 'aave',
        healthFactor: hf,
        totalDebtUsd,
        totalCollateralUsd,
        severity,
      });
    }

    if (summary.moola) {
      const m = summary.moola;
      const totalDebtUsd = Number(m.totalDebtUsd ?? m.totalDebt ?? 0);
      const totalCollateralUsd = Number(m.totalCollateralUsd ?? m.totalCollateral ?? 0);
      const hf = typeof m.healthFactor === 'number' && Number.isFinite(m.healthFactor) ? m.healthFactor : null;
      const severity: 'healthy' | 'warning' | 'critical' =
        totalDebtUsd > 0 && hf !== null
          ? hf <= criticalThreshold
            ? 'critical'
            : hf <= warningThreshold
            ? 'warning'
            : 'healthy'
          : 'healthy';
      positions.push({
        chain: 'celo',
        protocol: 'moola',
        healthFactor: hf,
        totalDebtUsd,
        totalCollateralUsd,
        severity,
      });
    }

    const atRisk = positions.filter((p) => p.severity !== 'healthy');
    let alertsSent = 0;

    if (atRisk.length > 0) {
      const { linked, chatId } = await this.getLinkStatus(userId);
      if (linked && chatId) {
        const hasCritical = atRisk.some((p) => p.severity === 'critical');
        const header = hasCritical
          ? '🚨 <b>CRITICAL LENDING LIQUIDATION RISK</b>'
          : '⚠️ <b>Lending Health Factor Warning</b>';
        const lines = atRisk.map(
          (p) =>
            `• <b>${escapeHtml(p.protocol.toUpperCase())} (${escapeHtml(p.chain)})</b>: HF <b>${p.healthFactor?.toFixed(2)}</b> | Debt $${p.totalDebtUsd.toFixed(2)} / Collat $${p.totalCollateralUsd.toFixed(2)}`
        );
        await this.safeSend(
          chatId,
          `${header}\nWallet: <code>${escapeHtml(walletAddress)}</code>\n${lines.join('\n')}\n\nRepay debt or add collateral in YUKI → Lending.`
        );
        alertsSent = atRisk.length;
      }
    }

    return { walletAddress, alertsSent, lowestHealthFactor: summary.lowestHealthFactor, positions };
  }
}

export const yukiTelegramService = new YukiTelegramService();
