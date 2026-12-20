/**
 * ════════════════════════════════════════════════════════════════════════════════
 * YUKI Portfolio Router
 * ════════════════════════════════════════════════════════════════════════════════
 *
 * Mount point: /v1/yuki/portfolio
 * Aggregates real CEX balances, open futures positions, and USD valuations across
 * the authenticated user's connected cex_credentials.
 */

import { Router, type Request, type Response } from 'express';
import { authenticateToken } from '../../../middleware/auth';
import { ApiResponse } from '../../../utils/apiResponse';
import { logger } from '../../../utils/logger';
import { pool } from '../../../db';
import { ccxtService } from '../../../services/ccxtService';
import { priceOracle } from '../../../services/priceOracle';

const router = Router();

router.use(authenticateToken as any);

/**
 * GET /v1/yuki/portfolio
 * Returns aggregated portfolio balances and open positions across user's connected CEX accounts.
 */
router.get('/', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).user?.id || (req as any).user?.sub;
    if (!userId) {
      return res.status(401).json(ApiResponse.error('Authentication required'));
    }

    const credResult = await pool.query(
      `SELECT id, exchange, label, is_sandbox
       FROM cex_credentials
       WHERE user_id = $1 AND is_active = true
       ORDER BY created_at DESC`,
      [userId]
    );

    const credentials = credResult.rows;
    if (credentials.length === 0) {
      return res.json(
        ApiResponse.success({
          totalValueUsd: 0,
          timestamp: new Date().toISOString(),
          assets: [],
          accounts: [],
          openPositions: [],
          performance: {
            unrealizedPnlUsd: 0,
            openPositionCount: 0,
            connectedAccounts: 0,
          },
          warnings: [],
        })
      );
    }

    const warnings: Array<{ credentialId: string; exchange: string; error: string }> = [];
    const aggregatedAmounts = new Map<string, number>();
    const accounts: Array<{
      credentialId: string;
      exchange: string;
      label: string | null;
      isSandbox: boolean;
      balances: Record<string, { free: number; used: number; total: number }>;
    }> = [];
    const openPositions: any[] = [];

    await Promise.all(
      credentials.map(async (cred: any) => {
        const credentialId = String(cred.id);
        const exchange = String(cred.exchange);

        const [balRes, posRes] = await Promise.allSettled([
          ccxtService.getBalancesForCredential(credentialId, userId),
          ccxtService.fetchOpenPositionsForCredential(credentialId, userId),
        ]);

        const balances: Record<string, { free: number; used: number; total: number }> = {};
        if (balRes.status === 'fulfilled' && balRes.value) {
          for (const [asset, info] of Object.entries(balRes.value as Record<string, any>)) {
            const total = Number(info?.total ?? 0);
            if (total > 0) {
              const sym = asset.toUpperCase();
              balances[sym] = {
                free: Number(info?.free ?? 0),
                used: Number(info?.used ?? 0),
                total,
              };
              aggregatedAmounts.set(sym, (aggregatedAmounts.get(sym) ?? 0) + total);
            }
          }
        } else if (balRes.status === 'rejected') {
          warnings.push({
            credentialId,
            exchange,
            error: balRes.reason?.message || 'Failed to fetch balances',
          });
        }

        if (posRes.status === 'fulfilled' && Array.isArray(posRes.value)) {
          for (const pos of posRes.value) {
            openPositions.push({
              credentialId,
              exchange,
              ...pos,
            });
          }
        } else if (posRes.status === 'rejected') {
          warnings.push({
            credentialId,
            exchange,
            error: posRes.reason?.message || 'Failed to fetch open positions',
          });
        }

        accounts.push({
          credentialId,
          exchange,
          label: cred.label || null,
          isSandbox: Boolean(cred.is_sandbox),
          balances,
        });
      })
    );

    const symbols = Array.from(aggregatedAmounts.keys());
    let priceMap = new Map<string, number>();
    if (symbols.length > 0) {
      try {
        const valuations = await priceOracle.getValuationPrices(symbols);
        for (const [sym, val] of valuations.entries()) {
          priceMap.set(sym.toUpperCase(), Number(val?.priceUsd ?? 0));
        }
      } catch {
        // Fallback per-symbol lookup if batch valuation fails
        await Promise.all(
          symbols.map(async (sym) => {
            try {
              const p = await priceOracle.getPrice(sym);
              if (p?.priceUsd) priceMap.set(sym, p.priceUsd);
            } catch {
              priceMap.set(sym, 0);
            }
          })
        );
      }
    }

    const rawAssets = symbols.map((symbol) => {
      const amount = aggregatedAmounts.get(symbol) ?? 0;
      const priceUsd = priceMap.get(symbol) ?? 0;
      const valueUsd = amount * priceUsd;
      return { symbol, amount, priceUsd, valueUsd };
    });

    const totalValueUsd = rawAssets.reduce((sum, a) => sum + a.valueUsd, 0);
    const assets = rawAssets
      .map((a) => ({
        ...a,
        allocation: totalValueUsd > 0 ? Number((a.valueUsd / totalValueUsd).toFixed(6)) : 0,
      }))
      .sort((a, b) => b.valueUsd - a.valueUsd);

    const unrealizedPnlUsd = openPositions.reduce(
      (sum, p) => sum + Number(p?.unrealizedPnl ?? p?.unrealizedProfit ?? 0),
      0
    );

    return res.json(
      ApiResponse.success({
        totalValueUsd: Number(totalValueUsd.toFixed(2)),
        timestamp: new Date().toISOString(),
        assets,
        accounts,
        openPositions,
        performance: {
          unrealizedPnlUsd: Number(unrealizedPnlUsd.toFixed(2)),
          openPositionCount: openPositions.length,
          connectedAccounts: credentials.length,
        },
        warnings,
      })
    );
  } catch (error) {
    logger.error('Failed to fetch portfolio', { error });
    return res.status(500).json(ApiResponse.error('Failed to fetch portfolio'));
  }
});

export default router;
