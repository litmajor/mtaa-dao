/**
 * CONSOLIDATED PAYMENT ROUTES
 * 
 * Integrates: PaymentGatewayService, PaymentRecoveryWorkflowService,
 *             PaymentRecoverySAGAOrchestrator, PaymentExecutionService
 * 
 * CHANGES:
 * - All provider initiations route through paymentGatewayService (single path)
 * - Verified webhooks use the payment command bus and canonical wallet accounting
 * - Provider identifiers are persisted under database uniqueness constraints
 * - Recovery workflow endpoints for manual intervention resolution
 * - Reversibility endpoints for grace-period reversals
 * - SAGA admin endpoints for reconciliation
 * - All error handling uses updated PaymentErrorHandler signatures
 */

import express, { type Request, type Response } from 'express';
import crypto from 'crypto';
import { db } from './db';
import { paymentTransactions, users, daoContributions } from '../shared/schema';
import { eq, sql, and, gte, ne } from 'drizzle-orm';
import { paymentGatewayService } from './services/paymentGatewayService';
import { paymentRecoveryWorkflowService } from './services/paymentRecoveryWorkflowService';
import { paymentRecoverySAGA } from './services/PaymentRecoverySAGAOrchestrator';
import { commandBus } from './domain/setup';
import { PaymentCommandTypes } from './domain/payments/PaymentCommands';
import { PaymentExecutionService } from './services/paymentExecutionService';
import { ReversibilityService } from './services/reversibilityService';
import {
  PaymentError,
  PaymentErrorHandler,
  PaymentErrorCode,
  PaymentValidator
} from './services/paymentErrorHandler';
import { PaymentErrorMonitoringService } from './services/paymentErrorMonitoringService';
import { isAuthenticated } from './auth';
import { logger } from './utils/logger';
import { rateLimitMiddleware, withdrawalLimits, depositLimits } from './middleware/rateLimitConfig';
import { getEventEmitter } from './middleware/websocket-event-emitter';
import { constructStripeEventFromRaw } from './middleware/webhookValidators';
import { evaluateMpesaSettlementPolicy } from './services/mpesaSettlementPolicy';
import { paymentProviderAdapters, WebhookVerificationError } from './services/paymentProviderAdapters';

const router = express.Router();
export const paymentWebhookRouter = express.Router();

// ===== TYPE DEFINITIONS =====

type Provider = 'stripe' | 'paystack' | 'flutterwave' | 'mpesa' | 'kotanipay' | 'crypto' | 'minipay';

interface AuthenticatedRequest extends Request {
  user?: any;
}

import type { PaymentResponse } from './services/paymentGatewayService';

function isPaymentResponse(obj: any): obj is PaymentResponse {
  return obj && typeof obj === 'object' && 'success' in obj && 'reference' in obj;
}

// ===== HELPERS =====

function requireUserId(req: AuthenticatedRequest, res: Response): string | null {
  const userId = req.user?.claims?.id || req.body?.userId;
  if (!userId) {
    res.status(400).json({ success: false, message: 'userId is required' });
    return null;
  }
  return String(userId);
}

function makeReference(prefix: string): string {
  return `${prefix}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
}

function getMpesaWebhookUrl(): string {
  const baseUrl = process.env.APP_URL || process.env.BACKEND_URL || 'http://localhost:5000';
  return `${baseUrl.replace(/\/+$/, '')}/api/payment-gateway/webhooks/mpesa`;
}

function validateAmount(amount: any): number {
  return PaymentValidator.validateAmount(amount, { service: 'gateway', operation: 'routeValidation' });
}

async function settleVerifiedPayment(
  reference: string,
  provider: Provider,
  providerReference: string | undefined,
  metadata: Record<string, unknown>
): Promise<void> {
  const correlationId = crypto.randomUUID();
  const settlementEvidence = {
    ...metadata,
    settlementEvidenceVerified: true,
    settlementEvidenceVerifiedAt: new Date().toISOString(),
    settlementEvidenceProvider: provider,
  };
  const received = await commandBus.dispatch({
    id: crypto.randomUUID(),
    type: PaymentCommandTypes.ReceiveWebhook,
    actor: `provider-webhook:${provider}`,
    correlationId,
    timestamp: new Date(),
    payload: {
      reference,
      providerReference,
      providerData: settlementEvidence,
    },
  });
  if (!received.success) {
    throw new Error(`Could not record verified ${provider} webhook: ${received.error || 'unknown error'}`);
  }

  const completed = await commandBus.dispatch({
    id: crypto.randomUUID(),
    type: PaymentCommandTypes.CompletePayment,
    actor: `provider-webhook:${provider}`,
    correlationId,
    timestamp: new Date(),
    payload: { reference, providerMetadata: settlementEvidence },
  });
  if (!completed.success) {
    throw new Error(`Could not account verified ${provider} payment: ${completed.error || 'unknown error'}`);
  }
}

/**
 * Apply the normalized provider event through the canonical payment command handlers.
 */
async function processWebhook(
  provider: Provider,
  reference: string,
  status: 'completed' | 'failed',
  metadata: Record<string, unknown>,
  providerReference?: string
): Promise<boolean> {
  const [record] = await db
    .select({ status: paymentTransactions.status, provider: paymentTransactions.provider })
    .from(paymentTransactions)
    .where(eq(paymentTransactions.reference, reference))
    .limit(1);
  if (!record || record.provider !== provider) {
    throw new Error(`Payment not found for ${provider} reference ${reference}`);
  }
  if (record.status === 'completed' || record.status === 'failed') return false;

  if (status === 'completed') {
    await settleVerifiedPayment(reference, provider, providerReference, metadata);
    return true;
  }

  const correlationId = crypto.randomUUID();
  const received = await commandBus.dispatch({
    id: crypto.randomUUID(),
    type: PaymentCommandTypes.ReceiveWebhook,
    actor: `provider-webhook:${provider}`,
    correlationId,
    timestamp: new Date(),
    payload: { reference, providerReference, providerData: metadata },
  });
  if (!received.success) {
    throw new Error(`Could not record verified ${provider} webhook: ${received.error || 'unknown error'}`);
  }
  const failed = await commandBus.dispatch({
    id: crypto.randomUUID(),
    type: PaymentCommandTypes.FailPayment,
    actor: `provider-webhook:${provider}`,
    correlationId,
    timestamp: new Date(),
    payload: {
      reference,
      reason: `${provider} reported payment failure`,
      providerData: metadata,
    },
  });
  if (!failed.success) {
    throw new Error(`Could not record failed ${provider} payment: ${failed.error || 'unknown error'}`);
  }
  return false;
}

export async function reconcileMpesaCallback(callbackData: Record<string, any>, callbackToken?: string) {
  const checkoutRequestId = callbackData?.CheckoutRequestID;
  const resultCode = callbackData?.ResultCode;
  if (typeof checkoutRequestId !== 'string' || !checkoutRequestId || typeof resultCode !== 'number') {
    throw new Error('M-Pesa callback is missing CheckoutRequestID or ResultCode');
  }

  const items = Array.isArray(callbackData.CallbackMetadata?.Item)
    ? callbackData.CallbackMetadata.Item as Array<{ Name: string; Value: string | number }>
    : [];
  const amountItem = items.find((item) => item.Name === 'Amount');
  const receiptItem = items.find((item) => item.Name === 'MpesaReceiptNumber');
  const phoneItem = items.find((item) => item.Name === 'PhoneNumber');
  const result = await db.transaction(async (tx) => {
    const [record] = await tx
      .select()
      .from(paymentTransactions)
      .where(sql`COALESCE(
        metadata->>'checkoutRequestID',
        metadata->>'checkoutRequestId',
        metadata->>'CheckoutRequestID'
      ) = ${checkoutRequestId}`)
      .for('update')
      .limit(1);

    if (!record) throw new Error(`M-Pesa transaction not found for checkout request ${checkoutRequestId}`);

    const metadata = (record.metadata || {}) as Record<string, any>;
    const isContribution = metadata.purpose === 'dao_contribution';
    const isSuccess = resultCode === 0;
    let settlementStatus: string | undefined;
    const expectedToken = metadata.callbackToken;
    const supplied = typeof callbackToken === 'string' ? callbackToken : '';
    if (typeof expectedToken !== 'string' || !expectedToken ||
        supplied.length !== expectedToken.length ||
        !crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(expectedToken))) {
      throw new Error('Invalid M-Pesa callback authorization token');
    }
    if (record.status === 'completed' && isSuccess) {
      if (typeof receiptItem?.Value === 'string' &&
          typeof metadata.mpesaReceipt === 'string' &&
          String(receiptItem.Value).trim() !== String(metadata.mpesaReceipt).trim()) {
        throw new Error('M-Pesa callback receipt conflicts with the completed payment');
      }
      return { record, isContribution, isSuccess: true, settlementStatus };
    }
    if (record.status === 'completed' && !isSuccess) {
      return { record, isContribution, isSuccess: true };
    }

    if (record.status !== 'completed' && isSuccess) {
      const paidAmount = amountItem ? Number(amountItem.Value) : NaN;
      const expectedPhone = String(metadata.phone || '').replace(/\D/g, '').slice(-9);
      const callbackPhone = phoneItem ? String(phoneItem.Value).replace(/\D/g, '').slice(-9) : '';
      const amountMatches = Number.isFinite(paidAmount) &&
        paidAmount === Math.round(Number(record.amount));
      let userPhoneVerified = false;
      if (isContribution && !amountMatches) {
        throw new Error(`M-Pesa amount mismatch for checkout request ${checkoutRequestId}`);
      }
      if (!isContribution) {
        const [user] = await tx
          .select({
            id: users.id,
            phone: users.phone,
            phoneVerified: users.phoneVerified,
          })
          .from(users)
          .where(eq(users.id, record.userId))
          .for('update')
          .limit(1);
        userPhoneVerified = Boolean(
          user?.phoneVerified &&
          String(user.phone || '').replace(/\D/g, '').slice(-9) === expectedPhone
        );
      }
      const phoneVerified = expectedPhone.length === 9 &&
        callbackPhone.length === 9 &&
        expectedPhone === callbackPhone &&
        (isContribution || userPhoneVerified);
      if (isContribution && !phoneVerified) {
        throw new Error(`M-Pesa phone mismatch for checkout request ${checkoutRequestId}`);
      }
      if (!isContribution) {
        const receipt = receiptItem ? String(receiptItem.Value).trim() : '';
        const [priorPayment] = await tx
          .select({ id: paymentTransactions.id })
          .from(paymentTransactions)
          .where(and(
            eq(paymentTransactions.userId, record.userId),
            eq(paymentTransactions.provider, 'mpesa'),
            eq(paymentTransactions.status, 'completed'),
            ne(paymentTransactions.id, record.id),
          ))
          .limit(1);
        const recentPayments = await tx
          .select({ id: paymentTransactions.id })
          .from(paymentTransactions)
          .where(and(
            eq(paymentTransactions.userId, record.userId),
            eq(paymentTransactions.provider, 'mpesa'),
            eq(paymentTransactions.status, 'completed'),
            gte(paymentTransactions.createdAt, new Date(Date.now() - 24 * 60 * 60 * 1000)),
          ))
          .limit(1000);
        const [duplicateReceipt] = receipt
          ? await tx
              .select({ id: paymentTransactions.id })
              .from(paymentTransactions)
              .where(sql`${paymentTransactions.id} <> ${record.id}
                AND (
                  metadata->>'mpesaReceipt' = ${receipt}
                  OR metadata->>'mpesaReceiptNumber' = ${receipt}
                )`)
              .limit(1)
          : [undefined];
        const policy = evaluateMpesaSettlementPolicy({
          amount: Number.isFinite(paidAmount) ? paidAmount : 0,
          amountMatches,
          phoneVerified,
          isFirstPayment: !priorPayment,
          paymentsInLast24Hours: recentPayments.length,
          receiptUnique: Boolean(receipt) && !duplicateReceipt,
          riskFlagged: metadata.riskFlag === true || metadata.manualReview === true,
        });
        settlementStatus = policy.status;
        metadata.settlementStatus = policy.status;
        metadata.settlementReviewReasons = policy.reasons;
      }
    }

    const callbackMetadata = {
      mpesaResultCode: resultCode,
      mpesaResultDesc: String(callbackData.ResultDesc || ''),
      checkoutRequestID: checkoutRequestId,
      ...(receiptItem ? { mpesaReceipt: String(receiptItem.Value) } : {}),
      ...(amountItem ? { mpesaPaidAmount: Number(amountItem.Value) } : {}),
      ...(phoneItem ? { mpesaPaidPhone: String(phoneItem.Value) } : {}),
    };

    if (record.status !== 'completed' && isContribution) {
      await tx
        .update(paymentTransactions)
        .set({
          status: isSuccess ? 'completed' : 'failed',
          providerReference: receiptItem ? String(receiptItem.Value) : record.providerReference,
          metadata: { ...metadata, ...callbackMetadata },
          updatedAt: new Date(),
        })
        .where(eq(paymentTransactions.id, record.id));
    } else if (record.status !== 'completed') {
      await tx
        .update(paymentTransactions)
        .set({
          providerReference: receiptItem ? String(receiptItem.Value) : record.providerReference,
          metadata: { ...metadata, ...callbackMetadata },
          updatedAt: new Date(),
        })
        .where(eq(paymentTransactions.id, record.id));
    }

    if (isContribution) {
      const contributionId = metadata.contributionId;
      if (typeof contributionId !== 'string' || !contributionId) {
        throw new Error(`M-Pesa DAO contribution transaction ${record.reference} has no contributionId`);
      }
      const [contribution] = await tx
        .select()
        .from(daoContributions)
        .where(and(
          eq(daoContributions.id, contributionId),
          eq(daoContributions.daoId, String(metadata.daoId || ''))
        ))
        .for('update')
        .limit(1);
      if (!contribution || contribution.contributorId !== record.userId) {
        throw new Error(`M-Pesa contribution ${contributionId} does not match its payment transaction`);
      }
      if (Number(contribution.amount) !== Math.round(Number(record.amount))) {
        throw new Error(`M-Pesa contribution amount mismatch for ${contributionId}`);
      }

      const currentContributionMetadata = (contribution.metadata || {}) as Record<string, unknown>;
      const contributionAlreadyCredited = ['approved', 'completed', 'rotation_pending'].includes(contribution.status || '');
      await tx
        .update(daoContributions)
        .set({
          status: contributionAlreadyCredited ? contribution.status : isSuccess ? 'pending' : 'rejected',
          rejectionReason: contributionAlreadyCredited || isSuccess
            ? null
            : String(callbackData.ResultDesc || 'M-Pesa payment failed'),
          metadata: {
            ...currentContributionMetadata,
            ...callbackMetadata,
            paymentStatus: contributionAlreadyCredited || isSuccess ? 'confirmed' : 'failed',
          },
          updatedAt: new Date(),
        })
        .where(eq(daoContributions.id, contributionId));
    }

    return {
      record,
      isContribution,
      isSuccess,
      settlementStatus,
    };
  });

  const callbackMetadata = {
    mpesaCheckoutRequestId: checkoutRequestId,
    mpesaReceipt: receiptItem ? String(receiptItem.Value) : undefined,
    mpesaPaidAmount: amountItem ? Number(amountItem.Value) : undefined,
    mpesaPaidPhone: phoneItem ? String(phoneItem.Value) : undefined,
    settlementStatus: result.settlementStatus,
  };
  if (!result.isContribution && result.isSuccess &&
      result.settlementStatus === 'auto_approved' &&
      process.env.MPESA_AUTO_SETTLEMENT_ENABLED === 'true') {
    await settleVerifiedPayment(
      result.record.reference,
      'mpesa',
      receiptItem ? String(receiptItem.Value) : undefined,
      callbackMetadata,
    );
  } else if (!result.isContribution && !result.isSuccess) {
    await processWebhook('mpesa', result.record.reference, 'failed', callbackMetadata);
  }

  return {
    reference: result.record.reference,
    status: result.isContribution
      ? result.isSuccess ? 'completed' : 'failed'
      : result.isSuccess && result.settlementStatus === 'auto_approved' &&
          process.env.MPESA_AUTO_SETTLEMENT_ENABLED === 'true'
        ? 'completed'
        : result.isSuccess ? 'pending_review' : 'failed',
    contributionConfirmed: result.isContribution && result.isSuccess,
    alreadyCompleted: result.record.status === 'completed',
  };
}

export async function reconcileMpesaC2bCallback(callbackData: Record<string, any>) {
  const reference = typeof callbackData?.BillRefNumber === 'string'
    ? callbackData.BillRefNumber.trim()
    : '';
  const transactionId = typeof callbackData?.TransID === 'string'
    ? callbackData.TransID.trim()
    : '';
  const paidAmount = Number(callbackData?.TransAmount);
  const paidPhone = String(callbackData?.MSISDN ?? '').replace(/\D/g, '').slice(-9);
  const shortcode = String(
    process.env.MPESA_C2B_SHORTCODE ||
      process.env.MPESA_BUSINESS_SHORTCODE ||
      process.env.MPESA_SHORTCODE ||
      ''
  ).trim();

  if (!reference || !transactionId || !Number.isSafeInteger(paidAmount) || paidAmount <= 0 || !paidPhone) {
    throw new Error('M-Pesa C2B callback is missing a valid reference, transaction ID, amount, or phone');
  }
  if (callbackData.BusinessShortCode && shortcode &&
      String(callbackData.BusinessShortCode).trim() !== shortcode) {
    throw new Error('M-Pesa C2B shortcode mismatch');
  }

  const result = await db.transaction(async (tx) => {
    const [record] = await tx
      .select()
      .from(paymentTransactions)
      .where(and(
        eq(paymentTransactions.reference, reference),
        eq(paymentTransactions.provider, 'mpesa'),
        eq(paymentTransactions.type, 'deposit')
      ))
      .for('update')
      .limit(1);
    if (!record) throw new Error('M-Pesa C2B payment reference not found');

    const metadata = (record.metadata || {}) as Record<string, any>;
    if (metadata.purpose !== 'mpesa_c2b') {
      throw new Error('M-Pesa C2B reference is not a PayBill request');
    }

    const expectedPhone = String(metadata.phone || '').replace(/\D/g, '').slice(-9);
    if (record.status === 'completed') {
      if (metadata.mpesaReceipt !== transactionId) {
        throw new Error('M-Pesa C2B reference was already completed with a different transaction');
      }
      return {
        record,
        alreadyProcessed: true,
        settlementStatus: (metadata.settlementStatus as string | undefined) ?? 'pending_review',
      };
    }
    if (record.status !== 'pending') {
      throw new Error(`M-Pesa C2B payment cannot be completed from status ${record.status}`);
    }

    const [user] = await tx
      .select({ id: users.id, phone: users.phone, phoneVerified: users.phoneVerified })
      .from(users)
      .where(eq(users.id, record.userId))
      .for('update')
      .limit(1);

    const [duplicateReceipt] = await tx
      .select({ id: paymentTransactions.id })
      .from(paymentTransactions)
      .where(sql`${paymentTransactions.id} <> ${record.id}
        AND (
          metadata->>'mpesaReceipt' = ${transactionId}
          OR metadata->>'mpesaReceiptNumber' = ${transactionId}
        )`)
      .limit(1);
    const [priorPayment] = await tx
      .select({ id: paymentTransactions.id })
      .from(paymentTransactions)
      .where(and(
        eq(paymentTransactions.userId, record.userId),
        eq(paymentTransactions.provider, 'mpesa'),
        eq(paymentTransactions.status, 'completed'),
        ne(paymentTransactions.id, record.id),
      ))
      .limit(1);
    const recentPayments = await tx
      .select({ id: paymentTransactions.id })
      .from(paymentTransactions)
      .where(and(
        eq(paymentTransactions.userId, record.userId),
        eq(paymentTransactions.provider, 'mpesa'),
        eq(paymentTransactions.status, 'completed'),
        gte(paymentTransactions.createdAt, new Date(Date.now() - 24 * 60 * 60 * 1000)),
      ))
      .limit(1000);
    const policy = evaluateMpesaSettlementPolicy({
      amount: paidAmount,
      amountMatches: Number(record.amount) === paidAmount,
      phoneVerified: Boolean(
        user?.phoneVerified &&
        String(user.phone || '').replace(/\D/g, '').slice(-9) === paidPhone &&
        expectedPhone.length === 9 &&
        expectedPhone === paidPhone
      ),
      isFirstPayment: !priorPayment,
      paymentsInLast24Hours: recentPayments.length,
      receiptUnique: !duplicateReceipt,
      riskFlagged: metadata.riskFlag === true || metadata.manualReview === true,
    });

    await tx
      .update(paymentTransactions)
      .set({
        providerReference: transactionId,
        metadata: {
          ...metadata,
          settlementStatus: policy.status,
          settlementReviewReasons: policy.reasons,
          mpesaReceipt: transactionId,
          mpesaPaidAmount: paidAmount,
          mpesaPaidPhone: String(callbackData.MSISDN),
          mpesaC2bCallback: callbackData,
          confirmedAt: new Date().toISOString(),
        },
        updatedAt: new Date(),
      })
      .where(eq(paymentTransactions.id, record.id));

    return { record, alreadyProcessed: false, settlementStatus: policy.status };
  });

  if (!result.alreadyProcessed && result.settlementStatus === 'auto_approved' &&
      process.env.MPESA_AUTO_SETTLEMENT_ENABLED === 'true') {
    await settleVerifiedPayment(
      result.record.reference,
      'mpesa',
      transactionId,
      { provider: 'mpesa', mpesaReceipt: transactionId, paymentRail: 'c2b' }
    );
  }

  return {
    reference,
    transactionId,
    alreadyProcessed: result.alreadyProcessed,
    settlementStatus: result.settlementStatus,
  };
}

// ===== DEPOSIT / WITHDRAWAL (via PaymentGatewayService) =====

router.post('/deposit', [isAuthenticated, rateLimitMiddleware(depositLimits)], async (req: Request, res: Response) => {
  const traceId = PaymentErrorHandler.generateTraceId();
  try {
    const authReq = req as AuthenticatedRequest;
    const userId = requireUserId(authReq, res);
    if (!userId) return;

    const { provider, amount, currency, method, metadata, idempotencyKey: clientKey } = req.body;

    const result = await paymentGatewayService.initiateDeposit(provider, {
      userId,
      amount,
      currency,
      method,
      metadata,
      ...(provider === 'mpesa' ? { callbackUrl: getMpesaWebhookUrl() } : {}),
      idempotencyKey: clientKey
    });

    if (isPaymentResponse(result) ? (result.success || result.status === 'pending') : false) {
      const wsEmitter = getEventEmitter();
      const txId = isPaymentResponse(result) ? result.transactionId : `deposit_${Date.now()}`;
      wsEmitter.emitActivity('payment', txId, userId, 'initiated', {
        type: 'deposit',
        provider,
        amount,
        currency,
        method,
        status: isPaymentResponse(result) ? result.status : (result as any).status,
        transactionId: isPaymentResponse(result) ? result.transactionId : undefined,
        traceId
      });
    }

    const statusCode = isPaymentResponse(result) ? (result.success ? 200 : (result.status === 'pending' ? 202 : 400)) : 400;
    res.status(statusCode).json({ ...result, traceId });

  } catch (error: any) {
    logger.error('Deposit endpoint error', { traceId, message: error.message, code: error.code });

    if (error instanceof PaymentError) {
      PaymentErrorMonitoringService.recordError({
        timestamp: new Date(),
        errorCode: error.code,
        errorCategory: 'validation',
        provider: req.body.provider || 'unknown',
        operation: 'deposit',
        userId: req.user?.claims?.id,
        count: 1,
        retryCount: 0,
        statusCode: error.statusCode,
        message: error.message,
        context: error.context,
      });
      return res.status(error.statusCode).json(PaymentErrorHandler.toResponse(error));
    }

    const paymentError = PaymentErrorHandler.createError(
      PaymentErrorCode.UNKNOWN_ERROR,
      'Deposit request failed',
      { service: 'gateway', operation: 'deposit', traceId, userId: req.user?.claims?.id }
    );
    res.status(500).json(PaymentErrorHandler.toResponse(paymentError));
  }
});

router.post('/withdraw', [isAuthenticated, rateLimitMiddleware(withdrawalLimits)], async (req: Request, res: Response) => {
  const traceId = PaymentErrorHandler.generateTraceId();
  try {
    const authReq = req as AuthenticatedRequest;
    const userId = requireUserId(authReq, res);
    if (!userId) return;

    const { provider, amount, currency, method, metadata, idempotencyKey: clientKey } = req.body;

    const result = await paymentGatewayService.initiateWithdrawal(provider, {
      userId,
      amount,
      currency,
      method,
      metadata,
      idempotencyKey: clientKey
    });

    if (isPaymentResponse(result) ? (result.success || result.status === 'pending') : false) {
      const wsEmitter = getEventEmitter();
      const txId = isPaymentResponse(result) ? result.transactionId : `withdrawal_${Date.now()}`;
      wsEmitter.emitActivity('payment', txId, userId, 'initiated', {
        type: 'withdrawal',
        provider,
        amount,
        currency,
        method,
        status: isPaymentResponse(result) ? result.status : (result as any).status,
        transactionId: isPaymentResponse(result) ? result.transactionId : undefined,
        traceId
      });
    }

    const statusCode = isPaymentResponse(result) ? (result.success ? 200 : (result.status === 'pending' ? 202 : 400)) : 400;
    res.status(statusCode).json({ ...result, traceId });

  } catch (error: any) {
    logger.error('Withdrawal endpoint error', { traceId, message: error.message });

    if (error instanceof PaymentError) {
      PaymentErrorMonitoringService.recordError({
        timestamp: new Date(),
        errorCode: error.code,
        errorCategory: 'validation',
        provider: req.body.provider || 'unknown',
        operation: 'withdrawal',
        userId: req.user?.claims?.id,
        count: 1,
        retryCount: 0,
        statusCode: error.statusCode,
        message: error.message,
        context: error.context,
      });
      return res.status(error.statusCode).json(PaymentErrorHandler.toResponse(error));
    }

    const paymentError = PaymentErrorHandler.createError(
      PaymentErrorCode.UNKNOWN_ERROR,
      'Withdrawal request failed',
      { service: 'gateway', operation: 'withdrawal', traceId, userId: req.user?.claims?.id }
    );
    res.status(500).json(PaymentErrorHandler.toResponse(paymentError));
  }
});

// ===== VERIFICATION =====

router.get('/verify/:provider/:reference', isAuthenticated, async (req: Request, res: Response) => {
  const traceId = PaymentErrorHandler.generateTraceId();
  try {
    const { provider, reference } = req.params;

    const result = await paymentGatewayService.verifyTransaction(provider, reference);

    res.json({ success: true, data: result, traceId });

  } catch (error: any) {
    logger.error('Verify transaction error', { traceId, provider: req.params.provider, reference: req.params.reference, message: error.message });

    if (error instanceof PaymentError) {
      return res.status(error.statusCode).json(PaymentErrorHandler.toResponse(error));
    }

    const paymentError = PaymentErrorHandler.handleProviderError(
      req.params.provider,
      error,
      { service: 'gateway', operation: 'verifyTransaction', traceId, reference: req.params.reference }
    );
    res.status(paymentError.statusCode).json(PaymentErrorHandler.toResponse(paymentError));
  }
});

// ===== P2P TRANSFER (via PaymentExecutionService) =====

router.post('/p2p/transfer', isAuthenticated, async (req: Request, res: Response) => {
  const traceId = PaymentErrorHandler.generateTraceId();
  try {
    const authReq = req as AuthenticatedRequest;
    const userId = requireUserId(authReq, res);
    if (!userId) return;

    const { recipientId, amount, memo, simulation } = req.body;
    if (!recipientId || !amount) {
      return res.status(400).json({ success: false, message: 'recipientId and amount are required', traceId });
    }

    const executionService = new PaymentExecutionService(new ReversibilityService(db as any));
    const handler = new (await import('./services/paymentExecutionService')).P2PTransferExecutionHandler(executionService);

    const action = await handler.execute({
      userId,
      recipientId,
      amount: Number(amount),
      memo,
      simulation: simulation || {
        riskLevel: 'LOW',
        reversibilityWindow: { recommendedGracePeriodHours: 24 },
        summary: 'P2P transfer',
        beforeState: {},
        afterState: {},
        warnings: [],
        riskFactors: [],
        impactedEntities: []
      }
    });

    res.json({ success: true, action, traceId });

  } catch (error: any) {
    logger.error('P2P transfer error', { traceId, message: error.message });
    if (error instanceof PaymentError) {
      return res.status(error.statusCode).json(PaymentErrorHandler.toResponse(error));
    }
    res.status(500).json({ success: false, message: error.message, traceId });
  }
});

// ===== REVERSIBILITY ENDPOINTS =====

router.post('/reverse/:actionId', isAuthenticated, async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const userId = requireUserId(authReq, res);
    if (!userId) return;

    const { actionId } = req.params;
    const { reason } = req.body;

    const executionService = new PaymentExecutionService(new ReversibilityService(db as any));
    const reversed = await executionService.reversePaymentAction(actionId, userId, reason, (req.user as any)?.claims?.role);

    res.json({ success: true, reversed });

  } catch (error: any) {
    logger.error('Reverse action error', { actionId: req.params.actionId, message: error.message });
    res.status(500).json({ success: false, message: error.message });
  }
});

router.get('/reverse-options/:actionId', isAuthenticated, async (req: Request, res: Response) => {
  try {
    const executionService = new PaymentExecutionService(new ReversibilityService(db as any));
    const options = await executionService.getReverseOptions(req.params.actionId);
    res.json({ success: true, options });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.get('/pending-actions', isAuthenticated, async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const userId = requireUserId(authReq, res);
    if (!userId) return;

    const executionService = new PaymentExecutionService(new ReversibilityService(db as any));
    const pending = await executionService.getUserPendingPayments(userId);
    res.json({ success: true, pending });

  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ===== RECOVERY WORKFLOW ENDPOINTS =====

router.post('/recovery/:workflowId/consent', isAuthenticated, async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const userId = requireUserId(authReq, res);
    if (!userId) return;

    const workflow = await paymentRecoveryWorkflowService.grantUserConsent(req.params.workflowId, userId);
    res.json({ success: true, workflow });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.post('/recovery/:workflowId/resolve', isAuthenticated, async (req: Request, res: Response) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const { resolutionType, notes } = req.body;
    const resolverId = authReq.user?.claims?.id;

    if (!resolverId) {
      return res.status(401).json({ success: false, message: 'Authentication required' });
    }

    const result = await paymentRecoveryWorkflowService.resolveManualIntervention(
      req.params.workflowId,
      resolverId,
      { type: resolutionType, notes }
    );

    res.json({ success: true, result });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.get('/recovery/metrics', isAuthenticated, async (req: Request, res: Response) => {
  try {
    const hoursBack = Number(req.query.hours) || 24;
    const metrics = await paymentRecoveryWorkflowService.getRecoveryMetrics(hoursBack);
    res.json({ success: true, metrics });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ===== SAGA ADMIN ENDPOINTS =====

router.post('/saga/:sagaId/reconcile', isAuthenticated, async (req: Request, res: Response) => {
  try {
    const result = await paymentRecoverySAGA.reconcileSaga(req.params.sagaId);
    res.json({ success: true, result });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.post('/saga/:sagaId/abandon', isAuthenticated, async (req: Request, res: Response) => {
  try {
    const { reason } = req.body;
    await paymentRecoverySAGA.abandonSAGA(req.params.sagaId, reason || 'Manual abandonment');
    res.json({ success: true, message: 'SAGA abandoned' });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.get('/saga/:sagaId', isAuthenticated, async (req: Request, res: Response) => {
  try {
    const saga = await paymentRecoverySAGA.getSAGAState(req.params.sagaId);
    if (!saga) return res.status(404).json({ success: false, message: 'SAGA not found' });
    res.json({ success: true, saga });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ===== WEBHOOKS (all providers) =====

paymentWebhookRouter.post(['/stripe', '/stripe/webhook', '/webhooks/stripe'], express.raw({ type: 'application/json' }), async (req: Request, res: Response) => {
  try {
    const stripeSecret = process.env.STRIPE_WEBHOOK_SECRET;
    if (!stripeSecret) {
      return res.status(500).json({ success: false, message: 'Stripe webhook not configured' });
    }

    const event = constructStripeEventFromRaw(req, stripeSecret) as any;
    const object = event?.data?.object || {};
    const reference = object?.metadata?.reference;

    if (!reference) {
      return res.status(400).json({ success: false, message: 'Missing reference' });
    }

    const status = event.type === 'payment_intent.succeeded' ? 'completed' :
      event.type === 'payment_intent.payment_failed' ? 'failed' : undefined;
    if (!status) return res.json({ received: true });
    await processWebhook('stripe', reference, status, {
      stripeId: object.id,
      eventType: event.type,
    }, object.id === undefined || object.id === null ? undefined : String(object.id));

    res.json({ received: true });
  } catch (error: any) {
    logger.error('Stripe webhook error', { message: error.message });
    res.status(500).json({ success: false, message: error.message });
  }
});

paymentWebhookRouter.post(['/paystack', '/paystack/webhook', '/webhooks/paystack'], async (req: Request, res: Response) => {
  try {
    const event = await paymentProviderAdapters.paystack.verifyWebhook(req);
    if (event.status !== 'pending') {
      await processWebhook(event.provider, event.reference, event.status, event.providerData, event.providerReference);
    }
    res.json({ success: true, message: 'Webhook accepted' });
  } catch (error: any) {
    logger.error('Paystack webhook error', { message: error.message });
    const statusCode = error instanceof WebhookVerificationError ? 401 : 500;
    res.status(statusCode).json({ success: false, message: error.message });
  }
});

paymentWebhookRouter.post(['/flutterwave', '/flutterwave/webhook', '/webhooks/flutterwave'], async (req: Request, res: Response) => {
  try {
    const event = await paymentProviderAdapters.flutterwave.verifyWebhook(req);
    if (event.status !== 'pending') {
      await processWebhook(event.provider, event.reference, event.status, event.providerData, event.providerReference);
    }
    res.json({ success: true, message: 'Webhook accepted' });
  } catch (error: any) {
    logger.error('Flutterwave webhook error', { message: error.message });
    const statusCode = error instanceof WebhookVerificationError ? 401 : 500;
    res.status(statusCode).json({ success: false, message: error.message });
  }
});

// M-Pesa Daraja callback
paymentWebhookRouter.post(['/mpesa', '/mpesa/callback', '/webhooks/mpesa'], async (req: Request, res: Response) => {
  try {
    const callbackData = req.body?.Body?.stkCallback;
    if (!callbackData) {
      return res.status(400).json({ success: false, message: 'Invalid callback structure' });
    }

    const result = await reconcileMpesaCallback(callbackData, req.query.token as string | undefined);
    res.json({
      ResultCode: '0',
      ResultDesc: 'Accepted',
      paymentStatus: result.status,
      contributionConfirmed: result.contributionConfirmed,
    });
  } catch (error: any) {
    logger.error('M-Pesa webhook error', { message: error.message });
    res.status(500).json({ ResultCode: '1', ResultDesc: error.message });
  }
});

paymentWebhookRouter.post(['/kotanipay', '/kotanipay/webhook'], async (req: Request, res: Response) => {
  try {
    const signature = (req.headers['x-kotani-signature'] as string) || '';
    if (process.env.NODE_ENV === 'production' && !signature) {
      return res.status(401).json({ success: false, message: 'Missing signature' });
    }

    if (signature && process.env.KOTANIPAY_WEBHOOK_SECRET) {
      const computed = crypto
        .createHmac('sha256', process.env.KOTANIPAY_WEBHOOK_SECRET)
        .update(JSON.stringify(req.body))
        .digest('hex');

      if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(computed))) {
        return res.status(401).json({ success: false, message: 'Invalid signature' });
      }
    }

    const { externalId, status, txhash } = req.body;
    if (!externalId) {
      return res.status(400).json({ success: false, message: 'Missing externalId' });
    }

    const mappedStatus = ['success', 'completed', 'successful'].includes(String(status).toLowerCase()) ? 'completed' : 'failed';
    await processWebhook('kotanipay', externalId, mappedStatus, {
      kotaniStatus: status,
      txhash
    }, txhash);

    res.json({ success: true, message: 'Webhook processed' });
  } catch (error: any) {
    logger.error('KotaniPay webhook error', { message: error.message });
    res.status(500).json({ success: false, message: error.message });
  }
});

// Generic crypto webhook
paymentWebhookRouter.post(['/crypto', '/crypto/webhook'], async (req: Request, res: Response) => {
  try {
    const { paymentReference, txHash, status } = req.body;
    if (!paymentReference || !txHash) {
      return res.status(400).json({ success: false, message: 'paymentReference and txHash required' });
    }

    const mapped = ['confirmed', 'success', 'completed'].includes(String(status).toLowerCase()) ? 'completed' : 'failed';
    await processWebhook('crypto', paymentReference, mapped, { txHash }, txHash);

    res.json({ success: true, message: 'Webhook processed' });
  } catch (error: any) {
    logger.error('Crypto webhook error', { message: error.message });
    res.status(500).json({ success: false, message: error.message });
  }
});

// MiniPay confirmation
paymentWebhookRouter.post(['/minipay', '/minipay/webhook'], async (req: Request, res: Response) => {
  try {
    const { paymentReference, txHash } = req.body;
    if (!paymentReference || !txHash) {
      return res.status(400).json({ success: false, message: 'paymentReference and txHash required' });
    }

    await processWebhook('minipay', paymentReference, 'completed', { txHash }, txHash);

    res.json({ success: true, message: 'MiniPay confirmed' });
  } catch (error: any) {
    logger.error('MiniPay webhook error', { message: error.message });
    res.status(500).json({ success: false, message: error.message });
  }
});

// ===== LEGACY DIRECT INITIATIONS (redirect to gateway service) =====

// These maintain backward compatibility but route through gateway service
router.post('/:provider/initiate', isAuthenticated, async (req: AuthenticatedRequest, res: Response) => {
  const traceId = PaymentErrorHandler.generateTraceId();
  try {
    const userId = requireUserId(req, res);
    if (!userId) return;

    const provider = req.params.provider as Provider;
    const { amount, currency, method, metadata, daoId } = req.body;

    // Map legacy routes to gateway service
    const result = await paymentGatewayService.initiateDeposit(provider, {
      userId,
      amount,
      currency: currency || 'KES',
      method: method || 'mobile_money',
      metadata: { ...metadata, daoId },
      ...(provider === 'mpesa' ? { callbackUrl: getMpesaWebhookUrl() } : {})
    });

    res.status(result.success ? 200 : 202).json({ ...result, traceId });

  } catch (error: any) {
    logger.error('Legacy initiate error', { traceId, provider: req.params.provider, message: error.message });
    res.status(500).json({ success: false, message: error.message, traceId });
  }
});

router.use('/webhooks', paymentWebhookRouter);

export default router;