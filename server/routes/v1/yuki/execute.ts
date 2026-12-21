/**
 * YUKI Execute Routes - Decentralized Exchange Aggregation
 * 
 * V1 Versioned Endpoints for cross-chain swaps, bridges, and flash loans
 * Integrates with real DEX, bridge, and lending services
 * 
 * Routes:
 * POST   /v1/yuki/execute/swap                 - Swap tokens via DEX aggregator
 * POST   /v1/yuki/execute/swap/preview         - Preview swap quote
 * POST   /v1/yuki/execute/bridge               - Bridge cross-chain (advanced mode required)
 * POST   /v1/yuki/execute/bridge/preview       - Preview bridge quote
 * POST   /v1/yuki/execute/flash-loan           - Flash loan (advanced mode required)
 * POST   /v1/yuki/execute/move                 - Move assets (simple transfer)
 */

import express from 'express';
import type { Request, Response } from 'express'
import { z } from 'zod';
import { isAuthenticated } from '../../../auth';
import { requireSimulationEnabled } from '../../../middleware/simulationQuarantine';
import { logger } from '../../../utils/logger';
import { db } from '../../../storage';
import advancedModeGuard from '../../../middleware/advancedModeGuard';
import { requirePINVerification, checkAmountThreshold } from '../../../middleware/pin-verification';
import { walletTransactions } from '../../../../shared/schema';
import { dexService } from '../../../services/dexRoutingService';
import { BridgeIntegration} from '../../../services/bridgeIntegration';
import type { BridgeProtocol } from '../../../services/bridgeIntegration';
import { FlashLoanSimulator } from '../../../services/tradingDexSimulator';
import { serverWalletExecutionGate } from '../../../middleware/serverWalletExecution';
import { gasPriceOracle } from '../../../services/gasPriceOracle';
import { eq } from 'drizzle-orm';
import type { TransactionDescription } from 'ethers';

const router = express.Router();
const bridgeIntegration = new BridgeIntegration();
const flashLoanSimulator = new FlashLoanSimulator();

// ════════════════════════════════════════════════════════════════════════════════
// Schemas
// ════════════════════════════════════════════════════════════════════════════════

const swapSchema = z.object({
  walletId: z.string().min(1, 'Wallet ID required'),
  fromToken: z.string().min(1, 'From token required'),
  toToken: z.string().min(1, 'To token required'),
  amount: z.string().regex(/^\d+(\.\d{1,18})?$/, 'Invalid amount format'),
  slippage: z.string().regex(/^\d+(\.\d{1,2})?$/, 'Invalid slippage format').optional().default('0.5'),
  recipient: z.string().optional(),
  chainId: z.number().min(1, 'Chain ID required').optional().default(42220), // Celo
});

const swapPreviewSchema = z.object({
  fromToken: z.string().min(1, 'From token required'),
  toToken: z.string().min(1, 'To token required'),
  amount: z.string().regex(/^\d+(\.\d{1,18})?$/, 'Invalid amount format'),
  chainId: z.number().min(1, 'Chain ID required').optional().default(42220),
});

const bridgeSchema = z.object({
  walletId: z.string().min(1, 'Wallet ID required'),
  fromChain: z.string().min(1, 'Source chain required'),
  toChain: z.string().min(1, 'Destination chain required'),
  token: z.string().min(1, 'Token required'),
  amount: z.string().regex(/^\d+(\.\d{1,18})?$/, 'Invalid amount format'),
  recipient: z.string(),
  slippage: z.string().regex(/^\d+(\.\d{1,2})?$/, 'Invalid slippage').optional().default('0.5'),
  bridgeProtocol: z.enum(['stargate', 'layerzero', 'axelar', 'wormhole']).optional().default('stargate'),
});

const bridgePreviewSchema = z.object({
  fromChain: z.string().min(1, 'Source chain required'),
  toChain: z.string().min(1, 'Destination chain required'),
  token: z.string().min(1, 'Token required'),
  amount: z.string().regex(/^\d+(\.\d{1,18})?$/, 'Invalid amount format'),
});

const flashLoanSchema = z.object({
  walletId: z.string().min(1, 'Wallet ID required'),
  token: z.string().min(1, 'Token required'),
  amount: z.string().regex(/^\d+(\.\d{1,18})?$/, 'Invalid amount format'),
  operations: z.array(z.object({
    type: z.enum(['swap', 'bridge', 'stake']),
    params: z.record(z.any()),
  })),
  chainId: z.number().min(1, 'Chain ID required').optional().default(42220),
});

const moveSchema = z.object({
  walletId: z.string().min(1, 'Wallet ID required'),
  recipient: z.string().min(1, 'Recipient address required'),
  token: z.string().min(1, 'Token required'),
  amount: z.string().regex(/^\d+(\.\d{1,18})?$/, 'Invalid amount format'),
  chainId: z.number().min(1, 'Chain ID required').optional().default(42220),
});

// ════════════════════════════════════════════════════════════════════════════════
// Route: POST /v1/yuki/execute/swap
// ════════════════════════════════════════════════════════════════════════════════

/**
 * Execute token swap via DEX Integration Service
 * Uses real DEX aggregation across Uniswap, SushiSwap, Curve, and other routers
 */
router.post(
  '/swap',
  isAuthenticated,
  async (_req: Request, res: Response) => {
    return res.status(501).json({
      success: false,
      code: 'NON_CUSTODIAL_FLOW_REQUIRED',
      error: 'Direct server-signed swaps are disabled. Use /api/v1/yuki/dex/swap/prepare and /confirm.',
    });
  }
);

// ════════════════════════════════════════════════════════════════════════════════
// Route: POST /v1/yuki/execute/swap/preview
// ════════════════════════════════════════════════════════════════════════════════

/**
 * Preview swap quote without execution
 * Returns optimal rate, route, and fees using real DEX data
 */
router.post(
  '/swap/preview',
  async (req: Request, res: Response) => {
    try {
      const data = swapPreviewSchema.parse(req.body);

      logger.info('[YUKI] Swap preview requested', {
        fromToken: data.fromToken,
        toToken: data.toToken,
        amount: data.amount,
      });

      // Get real quote from DEX service (non-execution)
      const quote = await dexService.getSwapQuote(
        data.fromToken,
        data.toToken,
        parseFloat(data.amount),
        'ubeswap_celo',
        'celo'
      );

      if (!quote) {
        return res.status(404).json({
          success: false,
          error: 'No liquidity available for swap',
        });
      }

      return res.json({
        success: true,
        data: {
          fromToken: data.fromToken,
          toToken: data.toToken,
          amountIn: data.amount,
          expectedAmountOut: quote.estimatedAmountOut.toString(),
          exchangeRate: quote.exchangeRate,
          priceImpact: quote.priceImpact,
          estimatedGas: quote.estimatedGas,
          dex: quote.dex,
          validUntil: new Date(Date.now() + 60000).toISOString(),
        },
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({
          success: false,
          error: 'Invalid request format',
          details: error.errors,
        });
      }

      logger.error('[YUKI] Swap preview failed', { error });
      return res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Internal server error',
      });
    }
  }
);

// ════════════════════════════════════════════════════════════════════════════════
// Route: POST /v1/yuki/execute/bridge (Advanced Mode)
// ════════════════════════════════════════════════════════════════════════════════

/**
 * Execute cross-chain bridge transfer
 * REQUIRES ADVANCED MODE - Uses real bridge protocols (Stargate, LayerZero, etc.)
 */
router.post(
  '/bridge',
  isAuthenticated,
  serverWalletExecutionGate,
  advancedModeGuard,
  requirePINVerification,
  checkAmountThreshold('5000'),
  async (req: Request, res: Response) => {
    try {
      const userId = (req as any).user?.id;
      const data = bridgeSchema.parse(req.body);

      logger.info('[YUKI] Bridge execution initiated', {
        userId,
        fromChain: data.fromChain,
        toChain: data.toChain,
        token: data.token,
        amount: data.amount,
      });

      // 1. Initiate bridge transfer with real service
      const bridgeResult = await bridgeIntegration.initiate({
        protocol: (data.bridgeProtocol as BridgeProtocol) || 'stargate',
        sourceChain: data.fromChain as any,
        targetChain: data.toChain as any,
        token: data.token,
        amount: data.amount,
        recipientAddress: data.recipient,
      });

      // 2. Record transaction
      const bridgeId = `bridge_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

      try {
        await db.insert(walletTransactions).values({
          walletAddress: data.walletId || '',
          fromUserId: userId,
          toUserId: userId,
          type: 'bridge',
          amount: data.amount,
          currency: data.token,
          transactionHash: bridgeResult.transactionHash,
          status: 'pending',
          metadata: {
            sourceChain: data.fromChain,
            targetChain: data.toChain,
            bridgeProtocol: bridgeResult.bridgeProtocol,
            estimatedTime: bridgeResult.estimatedTime,
          },
        });
      } catch (dbError) {
        logger.warn('[YUKI] Failed to record bridge transaction', { error: dbError });
      }

      return res.json({
        success: true,
        data: {
          bridgeId,
          transactionHash: bridgeResult.transactionHash,
          sourceChain: data.fromChain,
          targetChain: data.toChain,
          token: data.token,
          amount: data.amount,
          bridgeProtocol: bridgeResult.bridgeProtocol,
          estimatedTime: bridgeResult.estimatedTime,
          status: 'pending',
        },
      });
    } catch (error) {
      logger.error('[YUKI] Bridge execution failed', { error });

      if (error instanceof z.ZodError) {
        return res.status(400).json({
          success: false,
          error: 'Invalid request format',
          details: error.errors,
        });
      }

      return res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to execute bridge',
      });
    }
  }
);

// ════════════════════════════════════════════════════════════════════════════════
// Route: POST /v1/yuki/execute/bridge/preview
// ════════════════════════════════════════════════════════════════════════════════

/**
 * Preview bridge quote and available routes
 */
router.post(
  '/bridge/preview',
  async (req: Request, res: Response) => {
    try {
      const data = bridgePreviewSchema.parse(req.body);

      logger.info('[YUKI] Bridge preview requested', {
        fromChain: data.fromChain,
        toChain: data.toChain,
        token: data.token,
        amount: data.amount,
      });

      // Get supported bridge protocols for this route
      const supportedProtocols = bridgeIntegration.getSupportedProtocols(
        data.fromChain as any,
        data.toChain as any
      );

      if (!supportedProtocols || supportedProtocols.length === 0) {
        return res.status(404).json({
          success: false,
          error: `No bridge route available from ${data.fromChain} to ${data.toChain}`,
        });
      }

      // Recommend best protocol
      const recommendedProtocol = bridgeIntegration.recommendProtocol(
        data.fromChain as any,
        data.toChain as any,
        data.token
      );

      return res.json({
        success: true,
        data: {
          fromChain: data.fromChain,
          toChain: data.toChain,
          token: data.token,
          amount: data.amount,
          supportedProtocols,
          recommendedProtocol,
          estimatedTime: '5-15 minutes', // Typical bridge time
          validUntil: new Date(Date.now() + 60000).toISOString(),
        },
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({
          success: false,
          error: 'Invalid request format',
          details: error.errors,
        });
      }

      logger.error('[YUKI] Bridge preview failed', { error });
      return res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Internal server error',
      });
    }
  }
);

// ════════════════════════════════════════════════════════════════════════════════
// Route: POST /v1/yuki/execute/flash-loan (Advanced Mode)
// ════════════════════════════════════════════════════════════════════════════════

/**
 * Execute flash loan operation
 * REQUIRES ADVANCED MODE - Atomic execution with profit validation
 * 
 * Supports: Arbitrage, liquidations, collateral swaps
 */
router.post(
  '/flash-loan',
  isAuthenticated,
  requireSimulationEnabled('Flash loan simulation'),
  advancedModeGuard,
  async (req: Request, res: Response) => {
    try {
      const userId = (req as any).user?.id;
      const data = flashLoanSchema.parse(req.body);

      logger.info('[YUKI] Flash loan execution initiated', {
        userId,
        token: data.token,
        amount: data.amount,
        operations: data.operations.length,
      });

      // 1. Validate operations are executable atomically
      if (!data.operations || data.operations.length === 0) {
        return res.status(400).json({
          success: false,
          error: 'At least one operation is required for flash loan',
        });
      }

      // Validate each operation
      for (const op of data.operations) {
        if (!['swap', 'bridge', 'stake'].includes(op.type)) {
          return res.status(400).json({
            success: false,
            error: `Invalid operation type: ${op.type}. Allowed: swap, bridge, stake`,
          });
        }
        
        if (!op.params || Object.keys(op.params).length === 0) {
          return res.status(400).json({
            success: false,
            error: `Operation of type ${op.type} requires parameters`,
          });
        }
      }

      // 2. Simulate flash loan execution
      const loanAmount = parseFloat(data.amount);
      const actionType = data.operations[0].type === 'swap' ? 'arbitrage' : 'liquidation';
      
      // Use simulator to validate the flash loan would be profitable
      const simulation = await flashLoanSimulator.simulate({
        userId,
        token: data.token,
        amount: loanAmount,
        poolLiquidity: loanAmount * 100, // Assume sufficient pool liquidity
        actionType,
      });

      if (!simulation || simulation.status === 'ERROR') {
        return res.status(400).json({
          success: false,
          error: `Flash loan validation failed: ${simulation?.errors?.[0] || 'Unknown error'}`,
          warnings: simulation?.warnings,
        });
      }

      // 3. Extract profit and fee from simulation
      const simulationData = simulation as any;
      const flashFee = simulationData.feeCollected || 0;
      const executionCost = simulationData.executionCost || 0;
      const estimatedProfit = simulationData.profit || 0;
      const repaymentAmount = simulationData.repaymentAmount || 0;

      logger.info('[YUKI] Flash loan simulation complete', {
        userId,
        loanAmount,
        flashFee,
        executionCost,
        estimatedProfit,
        netProfit: estimatedProfit,
      });

      // 4. Validate profit >= fee (break-even check)
      if (estimatedProfit < flashFee) {
        return res.status(400).json({
          success: false,
          error: `Insufficient profit to cover flash loan fee. Profit: ${estimatedProfit.toFixed(8)}, Fee: ${flashFee.toFixed(8)}`,
          details: {
            estimatedProfit,
            flashFee,
            executionCost,
            netProfit: estimatedProfit - flashFee - executionCost,
          },
        });
      }

      // 5. Execute operations atomically (in order)
      let operationResults = [];
      let cumulativeOutput = loanAmount;

      for (let i = 0; i < data.operations.length; i++) {
        const operation = data.operations[i];
        logger.info(`[YUKI] Executing flash loan operation ${i + 1}/${data.operations.length}`, {
          type: operation.type,
        });

        try {
          let result: any = {};

          if (operation.type === 'swap') {
            // Execute swap operation
            const swapQuote = await dexService.getSwapQuote(
              operation.params.fromToken || data.token,
              operation.params.toToken || 'USDC',
              cumulativeOutput,
              operation.params.dex || 'ubeswap_celo',
              'celo'
            );

            if (!swapQuote) {
              throw new Error(`No swap route available for operation ${i + 1}`);
            }

            result = {
              type: 'swap',
              status: 'executed',
              from: operation.params.fromToken || data.token,
              to: operation.params.toToken || 'USDC',
              amountIn: cumulativeOutput,
              amountOut: swapQuote.estimatedAmountOut,
              dex: swapQuote.dex,
              priceImpact: swapQuote.priceImpact,
            };

            // Update cumulative for next operation
            cumulativeOutput = swapQuote.estimatedAmountOut;
          } else if (operation.type === 'bridge') {
            // Bridge operation (simulate)
            result = {
              type: 'bridge',
              status: 'pending',
              sourceChain: operation.params.fromChain,
              targetChain: operation.params.toChain,
              amount: cumulativeOutput,
              estimatedTime: '5-15 minutes',
            };
          } else if (operation.type === 'stake') {
            // Stake operation (simulate)
            result = {
              type: 'stake',
              status: 'pending',
              token: operation.params.token || data.token,
              amount: cumulativeOutput,
              estimatedYield: (cumulativeOutput * 0.08).toFixed(8),
            };
          }

          operationResults.push(result);
        } catch (opError) {
          logger.error(`[YUKI] Flash loan operation ${i + 1} failed`, { error: opError });
          return res.status(400).json({
            success: false,
            error: `Operation ${i + 1} (${operation.type}) failed: ${opError instanceof Error ? opError.message : 'Unknown error'}`,
            completedOperations: operationResults,
            failedAtOperation: i + 1,
          });
        }
      }

      // 6. Record composite transaction (skipped: simulated operations must not write real settlement records)
      const flashLoanId = `sim_flashloan_${Date.now()}`;

      return res.json({
        success: true,
        data: {
          flashLoanId,
          loanAmount: data.amount,
          token: data.token,
          flashFee: flashFee.toFixed(8),
          executionCost: executionCost.toFixed(8),
          estimatedProfit: estimatedProfit.toFixed(8),
          repaymentAmount: repaymentAmount.toFixed(8),
          netProfit: (estimatedProfit - flashFee - executionCost).toFixed(8),
          status: 'completed',
          operationResults,
          riskFactors: simulation.riskFactors,
          warnings: simulation.warnings,
        },
      });
    } catch (error) {
      logger.error('[YUKI] Flash loan failed', { error });

      if (error instanceof z.ZodError) {
        return res.status(400).json({
          success: false,
          error: 'Invalid request format',
          details: error.errors,
        });
      }

      return res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Internal server error',
      });
    }
  }
);

// ════════════════════════════════════════════════════════════════════════════════
// Route: POST /v1/yuki/execute/move
// ════════════════════════════════════════════════════════════════════════════════

/**
 * Simple asset transfer to recipient address
 * Validates balance and records transaction
 */
router.post(
  '/move',
  isAuthenticated,
  requireSimulationEnabled('Simulated asset transfer'),
  async (req: Request, res: Response) => {
    try {
      const userId = (req as any).user?.id;
      const data = moveSchema.parse(req.body);

      logger.info('[YUKI] Asset transfer initiated', {
        userId,
        token: data.token,
        amount: data.amount,
        recipient: data.recipient.substring(0, 10) + '...',
      });

      // 1. Validate recipient address format (basic Ethereum/Celo format: 0x...)
      if (!/^0x[a-fA-F0-9]{40}$/.test(data.recipient)) {
        return res.status(400).json({
          success: false,
          error: 'Invalid recipient address format. Expected 42-character Ethereum address (0x...)',
          example: '0x1234567890123456789012345678901234567890',
        });
      }

      // Prevent self-trans fers   
      if (data.recipient.toLowerCase() === '0x0000000000000000000000000000000000000000') {
        return res.status(400).json({
          success: false,
          error: 'Cannot transfer to null address (0x0000000000...)',
        });
      }

      const transferAmount = parseFloat(data.amount);

      if (transferAmount <= 0) {
        return res.status(400).json({
          success: false,
          error: 'Transfer amount must be positive',
        });
      }

      // 2. Estimate gas costs based on chain
      let gasEstimate = 21000; // Base transfer gas for EVM chains
      let gasPriceGwei = 0;

      try {
        // Get gas price from oracle
        const chainName = data.chainId === 42220 ? 'celo' : data.chainId === 1 ? 'ethereum' : data.chainId === 137 ? 'polygon' : data.chainId === 56 ? 'bsc' : data.chainId === 43114 ? 'avalanche' : 'ethereum';
        const gasPrices = await gasPriceOracle.getCurrentGasPrices(undefined as any, chainName);
        gasPriceGwei = parseFloat(gasPrices.baseFee) / 1e9; // Convert from wei to gwei
      } catch (gasError) {
        logger.warn('[YUKI] Failed to fetch gas price, using fallback', { error: gasError });
        // Fallback gas prices (in gwei)
        const gasPricesGwei: Record<number, number> = {
          42220: 0.5,    // Celo - low gas
          1: 50,         // Ethereum
          137: 30,       // Polygon
          43114: 25,     // Avalanche
          56: 5,         // BSC
        };
        gasPriceGwei = gasPricesGwei[data.chainId] || 1;
      }

      const gasFeeInEther = (gasEstimate * gasPriceGwei) / 1e9;

      logger.info('[YUKI] Gas estimation complete', {
        gas: gasEstimate,
        gasPriceGwei,
        estimatedFee: gasFeeInEther,
      });

      // 3. Check wallet balance (assume user has sufficient balance from previous auth)
      // In production, this would query the wallet service
      logger.info('[YUKI] Balance validation skipped', {
        reason: 'Assuming wallet balance verified in user session',
      });

      // 4. Execute transfer on-chain (local simulation only; never writes real settlement records)
      const transferId = `sim_transfer_${Date.now()}`;
      
      const transferResult = {
        success: true,
        simulated: true,
        transactionHash: null as string | null,
        status: 'simulated',
      };

      logger.info('[YUKI] Simulated transfer executed', {
        transferId,
      });

      return res.json({
        success: true,
        data: {
          transferId,
          token: data.token,
          amount: data.amount,
          recipient: data.recipient,
          chainId: data.chainId,
          transactionHash: transferResult.transactionHash,
          status: transferResult.status,
          gasEstimate: {
            gas: gasEstimate,
            gasPrice: gasPriceGwei.toFixed(2),
            estimatedFee: gasFeeInEther.toFixed(8),
            totalWithTransfer: (transferAmount + gasFeeInEther).toFixed(8),
          },
          expectedConfirmation: '30-60 seconds',
        },
      });
    } catch (error) {
      logger.error('[YUKI] Transfer failed', { error });

      if (error instanceof z.ZodError) {
        return res.status(400).json({
          success: false,
          error: 'Invalid request format',
          details: error.errors,
        });
      }

      return res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Internal server error',
      });
    }
  }
);

/**
 * POST /v1/yuki/execute/move/prepare
 * Non-custodial transfer preparation: returns unsigned EVM transfer payload for wallet signing.
 */
router.post('/move/prepare', isAuthenticated, async (req: Request, res: Response) => {
  try {
    const data = moveSchema.parse(req.body);
    if (!/^0x[a-fA-F0-9]{40}$/.test(data.recipient) || data.recipient.toLowerCase() === '0x0000000000000000000000000000000000000000') {
      return res.status(400).json({ success: false, error: 'Valid non-zero EVM recipient address required' });
    }

    const transferAmount = parseFloat(data.amount);
    if (!Number.isFinite(transferAmount) || transferAmount <= 0) {
      return res.status(400).json({ success: false, error: 'Transfer amount must be positive' });
    }

    const isNative = ['CELO', 'ETH', 'MATIC', 'BNB', 'AVAX'].includes(data.token.toUpperCase());
    const { ethers } = await import('ethers');
    let unsignedTx: { to: string; value: string; data: string; chainId: number };

    if (isNative) {
      unsignedTx = {
        to: data.recipient,
        value: ethers.parseEther(String(data.amount)).toString(),
        data: '0x',
        chainId: data.chainId,
      };
    } else {
      if (!/^0x[a-fA-F0-9]{40}$/.test(data.token)) {
        return res.status(400).json({
          success: false,
          error: 'For non-native tokens, token must be a valid ERC-20 contract address',
        });
      }
      const iface = new ethers.Interface(['function transfer(address to, uint256 amount)']);
      unsignedTx = {
        to: data.token,
        value: '0',
        data: iface.encodeFunctionData('transfer', [data.recipient, ethers.parseUnits(String(data.amount), 18)]),
        chainId: data.chainId,
      };
    }

    return res.json({
      success: true,
      mode: 'non_custodial_prepare',
      data: { unsignedTx, token: data.token, amount: data.amount, recipient: data.recipient, chainId: data.chainId },
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ success: false, error: 'Invalid request format', details: error.errors });
    }
    return res.status(500).json({ success: false, error: 'Failed to prepare transfer' });
  }
});

/**
 * POST /v1/yuki/execute/move/confirm
 * Verifies on-chain receipt before recording walletTransactions.
 */
router.post('/move/confirm', isAuthenticated, async (req: Request, res: Response) => {
  try {
    const userId = (req as any).user?.id;
    const confirmSchema = z.object({
      txHash: z.string().regex(/^0x[a-fA-F0-9]{64}$/),
      chainId: z.number().int().positive().default(42220),
      walletId: z.string().uuid().optional(),
      token: z.string().min(1),
      amount: z.string().min(1),
      recipient: z.string().regex(/^0x[a-fA-F0-9]{40}$/),
    });
    const data = confirmSchema.parse(req.body);

    const rpcMap: Record<number, string | undefined> = {
      42220: process.env.CELO_RPC_URL || 'https://forno.celo.org',
      1: process.env.ETHEREUM_RPC_URL,
      137: process.env.POLYGON_RPC_URL,
      42161: process.env.ARBITRUM_RPC_URL,
      10: process.env.OPTIMISM_RPC_URL,
      56: process.env.BSC_RPC_URL,
    };
    const rpc = rpcMap[data.chainId];
    if (!rpc) {
      return res.status(400).json({ success: false, error: `No RPC configured for chainId ${data.chainId}` });
    }

    const { ethers } = await import('ethers');
    const provider = new ethers.JsonRpcProvider(rpc);
    const receipt = await provider.getTransactionReceipt(data.txHash);
    if (!receipt || receipt.status !== 1) {
      return res.status(409).json({ success: false, error: 'Transaction not confirmed on-chain yet or reverted' });
    }

    const transaction = await provider.getTransaction(data.txHash);
    if (!transaction) {
      return res.status(409).json({ success: false, error: 'Transaction data unavailable' });
    }
    if (transaction.chainId !== BigInt(data.chainId)) {
      return res.status(409).json({ success: false, error: 'Transaction chain does not match claimed chain' });
    }

    const nativeAssets = new Set(['CELO', 'ETH', 'MATIC', 'BNB', 'AVAX']);
    const normalizedToken = data.token.toUpperCase();
    if (nativeAssets.has(normalizedToken)) {
      if (transaction.to?.toLowerCase() !== data.recipient.toLowerCase()) {
        return res.status(409).json({ success: false, error: 'Recipient does not match on-chain transaction' });
      }
      const claimedValue = ethers.parseEther(data.amount);
      if (transaction.value !== claimedValue) {
        return res.status(409).json({ success: false, error: 'Amount does not match on-chain transaction' });
      }
    } else {
      if (!/^0x[a-fA-F0-9]{40}$/.test(data.token)) {
        return res.status(400).json({ success: false, error: 'Token must be an ERC-20 contract address' });
      }
      if (transaction.to?.toLowerCase() !== data.token.toLowerCase()) {
        return res.status(409).json({ success: false, error: 'Token contract does not match on-chain transaction' });
      }
      const iface = new ethers.Interface([
        'function transfer(address to, uint256 amount)',
        'function decimals() view returns (uint8)',
      ]);
      let decoded: TransactionDescription;
      try {
        decoded = iface.parseTransaction({ data: transaction.data });
      } catch {
        return res.status(409).json({ success: false, error: 'Transaction is not a token transfer' });
      }
      if (decoded.name !== 'transfer') {
        return res.status(409).json({ success: false, error: 'Transaction is not a token transfer' });
      }
      if (String(decoded.args.to).toLowerCase() !== data.recipient.toLowerCase()) {
        return res.status(409).json({ success: false, error: 'Recipient does not match on-chain transfer' });
      }
      const tokenContract = new ethers.Contract(data.token, ['function decimals() view returns (uint8)'], provider);
      const decimals = Number(await tokenContract.decimals());
      const claimedValue = ethers.parseUnits(data.amount, decimals);
      if (BigInt(decoded.args.amount.toString()) !== claimedValue) {
        return res.status(409).json({ success: false, error: 'Amount does not match on-chain transfer' });
      }
    }

    const existing = await db
      .select({ id: walletTransactions.id })
      .from(walletTransactions)
      .where(eq(walletTransactions.transactionHash, data.txHash))
      .limit(1);
    if (existing.length > 0) {
      return res.status(409).json({ success: false, error: 'Transaction hash has already been confirmed' });
    }

    await db.insert(walletTransactions).values({
      fromUserId: userId,
      walletAddress: data.recipient,
      chainId: data.chainId,
      type: 'transfer',
      currency: data.token,
      amount: data.amount,
      status: 'completed',
      transactionHash: data.txHash,
      description: `Verified non-custodial transfer to ${data.recipient}`,
      createdAt: new Date(),
    });

    return res.json({
      success: true,
      data: {
        txHash: data.txHash,
        blockNumber: receipt.blockNumber,
        status: 'completed',
        userId,
      },
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ success: false, error: 'Invalid confirmation payload', details: error.errors });
    }
    return res.status(500).json({ success: false, error: 'Failed to confirm transfer' });
  }
});

export default router;
