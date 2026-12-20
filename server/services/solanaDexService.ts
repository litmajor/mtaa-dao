import { solanaIntegrationService } from './solanaIntegrationService';
import { logger } from '../utils/logger';

const JUPITER_QUOTE_URL = process.env.JUPITER_QUOTE_URL || 'https://quote-api.jup.ag/v6/quote';
const JUPITER_SWAP_URL = process.env.JUPITER_SWAP_URL || 'https://quote-api.jup.ag/v6/swap';

export const SOLANA_COMMON_MINTS: Record<string, { mint: string; decimals: number }> = {
  SOL: { mint: 'So11111111111111111111111111111111111111112', decimals: 9 },
  WSOL: { mint: 'So11111111111111111111111111111111111111112', decimals: 9 },
  USDC: { mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', decimals: 6 },
  USDT: { mint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', decimals: 6 },
  PYUSD: { mint: '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo', decimals: 6 },
  JUP: { mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', decimals: 6 },
  BONK: { mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', decimals: 5 },
};

export function resolveSolanaMint(symbolOrMint: string): { mint: string; decimals?: number } {
  const upper = symbolOrMint.trim().toUpperCase();
  if (SOLANA_COMMON_MINTS[upper]) return SOLANA_COMMON_MINTS[upper];
  return { mint: symbolOrMint.trim() };
}

export interface JupiterQuoteParams {
  inputMint: string;
  outputMint: string;
  amount: string; // integer base units (lamports / raw SPL units)
  slippageBps?: number;
}

export class SolanaDexService {
  async getQuote(params: JupiterQuoteParams): Promise<any> {
    const input = resolveSolanaMint(params.inputMint).mint;
    const output = resolveSolanaMint(params.outputMint).mint;
    const slippageBps = Math.min(Math.max(params.slippageBps ?? 50, 1), 1000);

    const qs = new URLSearchParams({
      inputMint: input,
      outputMint: output,
      amount: params.amount,
      slippageBps: String(slippageBps),
    });

    const resp = await fetch(`${JUPITER_QUOTE_URL}?${qs.toString()}`);
    if (!resp.ok) {
      const text = await resp.text().catch(() => '');
      throw new Error(`Jupiter quote failed (${resp.status}): ${text || resp.statusText}`);
    }
    return resp.json();
  }

  async prepareSwap(params: {
    userPublicKey: string;
    inputMint: string;
    outputMint: string;
    amount: string;
    slippageBps?: number;
  }): Promise<{
    mode: 'non_custodial_prepare';
    chain: 'solana';
    dex: 'jupiter_v6';
    quoteResponse: any;
    swapTransactionBase64: string;
    lastValidBlockHeight?: number;
  }> {
    if (!solanaIntegrationService.validateAddress(params.userPublicKey)) {
      throw new Error('Invalid Solana userPublicKey');
    }

    const quoteResponse = await this.getQuote({
      inputMint: params.inputMint,
      outputMint: params.outputMint,
      amount: params.amount,
      slippageBps: params.slippageBps,
    });

    const swapResp = await fetch(JUPITER_SWAP_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        quoteResponse,
        userPublicKey: params.userPublicKey,
        wrapAndUnwrapSol: true,
        dynamicComputeUnitLimit: true,
      }),
    });

    if (!swapResp.ok) {
      const text = await swapResp.text().catch(() => '');
      throw new Error(`Jupiter swap prepare failed (${swapResp.status}): ${text || swapResp.statusText}`);
    }

    const swapData: any = await swapResp.json();
    if (!swapData?.swapTransaction) {
      throw new Error('Jupiter did not return swapTransaction');
    }

    return {
      mode: 'non_custodial_prepare',
      chain: 'solana',
      dex: 'jupiter_v6',
      quoteResponse,
      swapTransactionBase64: swapData.swapTransaction,
      lastValidBlockHeight: swapData.lastValidBlockHeight,
    };
  }

  async confirmSwap(signature: string): Promise<{
    signature: string;
    status: string;
    fee: number;
    timestamp?: number;
  }> {
    try {
      const status = await solanaIntegrationService.getTransactionStatus(signature);
      return status;
    } catch (error) {
      logger.error('[SolanaDexService] Confirm swap status check failed', { signature, error });
      throw error;
    }
  }
}

export const solanaDexService = new SolanaDexService();
