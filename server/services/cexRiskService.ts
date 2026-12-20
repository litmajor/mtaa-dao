import { z } from 'zod';
import { pool } from '../db';
import { priceOracle } from './priceOracle';
import { logger } from '../utils/logger';

export class CexRiskError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(message: string, statusCode = 403, code = 'RISK_LIMIT_EXCEEDED') {
    super(message);
    this.name = 'CexRiskError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface CexRiskSettings {
  userId: string;
  maxDrawdownPct: number;
  maxLeverage: number;
  maxSingleOrderUsd: number;
  maxDailyVolumeUsd: number;
  allowedAssets: string[];
  autoStopLossEnabled: boolean;
  autoStopLossPct: number;
  killSwitchActive: boolean;
  updatedAt: string;
}

export const riskSettingsPatchSchema = z.object({
  maxDrawdownPct: z.number().min(1).max(100).optional(),
  maxLeverage: z.number().min(1).max(125).optional(),
  maxSingleOrderUsd: z.number().positive().max(10_000_000).optional(),
  maxDailyVolumeUsd: z.number().positive().max(50_000_000).optional(),
  allowedAssets: z.array(z.string().min(1).max(20)).max(100).optional(),
  autoStopLossEnabled: z.boolean().optional(),
  autoStopLossPct: z.number().min(0.1).max(90).optional(),
  killSwitchActive: z.boolean().optional(),
});

export type RiskSettingsPatch = z.infer<typeof riskSettingsPatchSchema>;

export interface EnforceOrderRiskInput {
  userId: string;
  symbol: string;
  amount: number;
  priceUsd?: number;
  leverage?: number;
}

export interface EnforceOrderRiskResult {
  allowed: true;
  notionalUsd: number;
  settings: CexRiskSettings;
}

let tableReady = false;

async function ensureRiskSettingsTable(): Promise<void> {
  if (tableReady) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS yuki_risk_settings (
      user_id VARCHAR PRIMARY KEY,
      max_drawdown_pct NUMERIC(10, 2) NOT NULL DEFAULT 15,
      max_leverage NUMERIC(10, 2) NOT NULL DEFAULT 3,
      max_single_order_usd NUMERIC(20, 4) NOT NULL DEFAULT 25000,
      max_daily_volume_usd NUMERIC(20, 4) NOT NULL DEFAULT 100000,
      allowed_assets JSONB NOT NULL DEFAULT '[]'::jsonb,
      auto_stop_loss_enabled BOOLEAN NOT NULL DEFAULT true,
      auto_stop_loss_pct NUMERIC(10, 2) NOT NULL DEFAULT 5,
      kill_switch_active BOOLEAN NOT NULL DEFAULT false,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);
  tableReady = true;
}

function defaultSettings(userId: string): CexRiskSettings {
  return {
    userId,
    maxDrawdownPct: 15,
    maxLeverage: 3,
    maxSingleOrderUsd: 25_000,
    maxDailyVolumeUsd: 100_000,
    allowedAssets: [],
    autoStopLossEnabled: true,
    autoStopLossPct: 5,
    killSwitchActive: false,
    updatedAt: new Date().toISOString(),
  };
}

function mapRow(row: any, userId: string): CexRiskSettings {
  const rawAssets = typeof row.allowed_assets === 'string'
    ? JSON.parse(row.allowed_assets)
    : (row.allowed_assets || []);

  return {
    userId: row.user_id || userId,
    maxDrawdownPct: Number(row.max_drawdown_pct ?? 15),
    maxLeverage: Number(row.max_leverage ?? 3),
    maxSingleOrderUsd: Number(row.max_single_order_usd ?? 25_000),
    maxDailyVolumeUsd: Number(row.max_daily_volume_usd ?? 100_000),
    allowedAssets: Array.isArray(rawAssets) ? rawAssets.map((a: unknown) => String(a).toUpperCase()) : [],
    autoStopLossEnabled: Boolean(row.auto_stop_loss_enabled ?? true),
    autoStopLossPct: Number(row.auto_stop_loss_pct ?? 5),
    killSwitchActive: Boolean(row.kill_switch_active ?? false),
    updatedAt: row.updated_at?.toISOString ? row.updated_at.toISOString() : String(row.updated_at || new Date().toISOString()),
  };
}

function extractBaseAsset(symbol: string): string {
  const clean = symbol.trim().toUpperCase();
  if (clean.includes('/')) return clean.split('/')[0];
  if (clean.includes('-')) return clean.split('-')[0];
  return clean;
}

export class CexRiskService {
  async getRiskSettings(userId: string): Promise<CexRiskSettings> {
    await ensureRiskSettingsTable();
    const res = await pool.query(
      `SELECT * FROM yuki_risk_settings WHERE user_id = $1 LIMIT 1`,
      [userId]
    );
    if (res.rows.length === 0) {
      return defaultSettings(userId);
    }
    return mapRow(res.rows[0], userId);
  }

  async updateRiskSettings(userId: string, rawPatch: unknown): Promise<CexRiskSettings> {
    const patch = riskSettingsPatchSchema.parse(rawPatch);
    await ensureRiskSettingsTable();
    const current = await this.getRiskSettings(userId);

    const next: CexRiskSettings = {
      ...current,
      maxDrawdownPct: patch.maxDrawdownPct ?? current.maxDrawdownPct,
      maxLeverage: patch.maxLeverage ?? current.maxLeverage,
      maxSingleOrderUsd: patch.maxSingleOrderUsd ?? current.maxSingleOrderUsd,
      maxDailyVolumeUsd: patch.maxDailyVolumeUsd ?? current.maxDailyVolumeUsd,
      allowedAssets: patch.allowedAssets
        ? Array.from(new Set(patch.allowedAssets.map((a) => a.trim().toUpperCase()).filter(Boolean)))
        : current.allowedAssets,
      autoStopLossEnabled: patch.autoStopLossEnabled ?? current.autoStopLossEnabled,
      autoStopLossPct: patch.autoStopLossPct ?? current.autoStopLossPct,
      killSwitchActive: patch.killSwitchActive ?? current.killSwitchActive,
      updatedAt: new Date().toISOString(),
    };

    const res = await pool.query(
      `INSERT INTO yuki_risk_settings (
        user_id, max_drawdown_pct, max_leverage, max_single_order_usd,
        max_daily_volume_usd, allowed_assets, auto_stop_loss_enabled,
        auto_stop_loss_pct, kill_switch_active, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, NOW())
      ON CONFLICT (user_id) DO UPDATE SET
        max_drawdown_pct = EXCLUDED.max_drawdown_pct,
        max_leverage = EXCLUDED.max_leverage,
        max_single_order_usd = EXCLUDED.max_single_order_usd,
        max_daily_volume_usd = EXCLUDED.max_daily_volume_usd,
        allowed_assets = EXCLUDED.allowed_assets,
        auto_stop_loss_enabled = EXCLUDED.auto_stop_loss_enabled,
        auto_stop_loss_pct = EXCLUDED.auto_stop_loss_pct,
        kill_switch_active = EXCLUDED.kill_switch_active,
        updated_at = NOW()
      RETURNING *`,
      [
        userId,
        next.maxDrawdownPct,
        next.maxLeverage,
        next.maxSingleOrderUsd,
        next.maxDailyVolumeUsd,
        JSON.stringify(next.allowedAssets),
        next.autoStopLossEnabled,
        next.autoStopLossPct,
        next.killSwitchActive,
      ]
    );

    return mapRow(res.rows[0], userId);
  }

  async setKillSwitch(userId: string, active: boolean): Promise<CexRiskSettings> {
    return this.updateRiskSettings(userId, { killSwitchActive: active });
  }

  async enforceOrderRisk(input: EnforceOrderRiskInput): Promise<EnforceOrderRiskResult> {
    const settings = await this.getRiskSettings(input.userId);

    if (settings.killSwitchActive) {
      throw new CexRiskError('Trading kill switch is active for this account', 403, 'KILL_SWITCH_ACTIVE');
    }

    if (input.leverage !== undefined && input.leverage > settings.maxLeverage) {
      throw new CexRiskError(
        `Requested leverage ${input.leverage}x exceeds maximum allowed ${settings.maxLeverage}x`,
        403,
        'MAX_LEVERAGE_EXCEEDED'
      );
    }

    const baseAsset = extractBaseAsset(input.symbol);
    if (settings.allowedAssets.length > 0 && !settings.allowedAssets.includes(baseAsset)) {
      throw new CexRiskError(
        `Asset ${baseAsset} is not in your allowedAssets risk policy`,
        403,
        'ASSET_NOT_ALLOWED'
      );
    }

    let unitPriceUsd = input.priceUsd;
    if (!unitPriceUsd || unitPriceUsd <= 0) {
      try {
        const quote = await priceOracle.getPrice(baseAsset);
        unitPriceUsd = quote?.priceUsd ?? 0;
      } catch (err) {
        logger.warn('[CexRiskService] Failed to fetch price for notional check', { baseAsset, err });
        unitPriceUsd = 0;
      }
    }

    const notionalUsd = unitPriceUsd > 0 ? input.amount * unitPriceUsd : 0;
    if (notionalUsd > settings.maxSingleOrderUsd) {
      throw new CexRiskError(
        `Order notional $${notionalUsd.toFixed(2)} exceeds single-order limit $${settings.maxSingleOrderUsd.toFixed(2)}`,
        403,
        'MAX_SINGLE_ORDER_EXCEEDED'
      );
    }

    if (notionalUsd > 0) {
      let dailyVolumeUsd = 0;
      try {
        const volRes = await pool.query(
          `SELECT COALESCE(SUM(COALESCE(amount, 0) * COALESCE(price, 0)), 0) AS daily_vol
           FROM cex_order_idempotency
           WHERE user_id = $1 AND created_at >= NOW() - INTERVAL '24 hours' AND result_error IS NULL`,
          [input.userId]
        );
        dailyVolumeUsd = Number(volRes.rows[0]?.daily_vol ?? 0);
      } catch {
        dailyVolumeUsd = 0;
      }

      if (dailyVolumeUsd + notionalUsd > settings.maxDailyVolumeUsd) {
        throw new CexRiskError(
          `Order would push 24h volume ($${(dailyVolumeUsd + notionalUsd).toFixed(2)}) above daily limit $${settings.maxDailyVolumeUsd.toFixed(2)}`,
          403,
          'MAX_DAILY_VOLUME_EXCEEDED'
        );
      }
    }

    return { allowed: true, notionalUsd, settings };
  }
}

export const cexRiskService = new CexRiskService();
