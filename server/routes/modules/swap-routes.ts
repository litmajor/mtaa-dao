import { Router } from 'express';
import { z } from 'zod';
import type { SwapQuote } from '../../services/crossChainSwapService';
import { crossChainSwapService } from '../../services/crossChainSwapService';
import { type SupportedChain } from '../../../shared/chainRegistry';
import { asyncHandler } from '../../middleware/errorHandler';
import { isAuthenticated } from '../../auth';
import { requirePINVerification, checkAmountThreshold } from '../../middleware/pin-verification';
import { swapQuoteSchema, swapExecuteSchema } from './validation-schemas';
import { serverWalletExecutionGate } from '../../middleware/serverWalletExecution';

const router = Router();

// Get swap quote
router.post('/swap/quote', isAuthenticated, asyncHandler(async (req, res) => {
  try {
    const validated = swapQuoteSchema.parse(req.body);
    
    const quote = await crossChainSwapService.getSwapQuote(
      validated.fromChain as SupportedChain,
      validated.toChain as SupportedChain,
      validated.fromToken,
      validated.toToken,
      validated.fromAmount,
      validated.slippageTolerance
    );

    res.json({
      success: true,
      data: quote
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({
        success: false,
        message: 'Invalid input',
        errors: error.errors
      });
    }
    throw error;
  }
}));

// Execute swap
router.post('/swap/execute', 
  isAuthenticated, 
  serverWalletExecutionGate,
  requirePINVerification,
  checkAmountThreshold('2000'), // Require PIN for swaps > $2k
  asyncHandler(async (req, res) => {
  try {
    const validated = swapExecuteSchema.parse(req.body);
    const userId = (req.user as any)?.claims?.sub;

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: 'User not authenticated'
      });
    }

    const quote = validated.quote as unknown as SwapQuote;
    const execution = await crossChainSwapService.executeSwap(
      userId,
      quote,
      validated.userAddress
    );

    res.json({
      success: true,
      data: execution
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({
        success: false,
        message: 'Invalid input',
        errors: error.errors
      });
    }
    throw error;
  }
}));

// Get swap status
router.get('/swap/:swapId', isAuthenticated, asyncHandler(async (req, res) => {
  const { swapId } = req.params;

  const status = await crossChainSwapService.getSwapExecutionStatus(swapId);

  if (!status) {
    return res.status(404).json({
      success: false,
      message: 'Swap not found'
    });
  }

  res.json({
    success: true,
    data: status
  });
}));

export const swapRoutes = router;
