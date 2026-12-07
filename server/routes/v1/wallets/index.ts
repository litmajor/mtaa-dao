/**
 * V1 Wallets Router - Complete Implementation
 * 
 * Main entry point for wallet API versioning.
 * Mounts all 8 wallet sub-routers with canonical endpoints:
 * - Core: CRUD operations (5 endpoints)
 * - Balance: Balance & portfolio (3 endpoints)  
 * - Setup: Initialization & recovery (17 endpoints)
 * - Sessions: Connection lifecycle (3 endpoints)
 * - Payments: Payments & bill-split (17 endpoints)
 * - Transfers: Native & token sends (5 endpoints)
 * - Savings: Savings goals (3 endpoints)
 * - Multisig: Multi-signature ops (8 endpoints)
 * 
 * Total: 61 endpoints under /api/v1/wallets hierarchy
 */

import express from 'express';

// Import sub-routers
import coreRouter from './core';
import balanceRouter from './balance';
import setupRouter from './setup';
import walletVaultRouter from './walletvault';
import vaultsRouter from './vaults';
import paymentsRouter from './payments';
import depositsRouter from './deposits';
import withdrawalsRouter from './withdrawals';
import inflowsRouter from './inflows';
import railsRouter from './rails';
import paymentLinksRouter from './payment-links';
import invoicesRouter from './invoices';
import escrowRouter from './escrow';
import transactionsRouter from './transactions';
import selfCustodyRampsRouter from './self-custody-ramps';

const router = express.Router();

/**
 * Core wallet CRUD operations (5 endpoints)
 * GET    /v1/wallets            List wallets
 * POST   /v1/wallets            Create wallet
 * GET    /v1/wallets/:id        Get wallet
 * PUT    /v1/wallets/:id        Update wallet
 * DELETE /v1/wallets/:id/deactivate Deactivate
 */
// Vaults must be mounted before the core router, whose '/:walletId' would otherwise
// capture '/vaults'.
router.use('/vaults', vaultsRouter);
router.use('/', coreRouter);

/**
 * Balance and portfolio operations (3 endpoints)
 * GET    /v1/wallets/:id/balance              Get balance
 * POST   /v1/wallets/:id/balance/sync         Sync balance
 * GET    /v1/wallets/:id/balance/portfolio    Get portfolio
 */
router.use('/', balanceRouter);

/**
 * Wallet setup and recovery (17 endpoints)
 * Full lifecycle: create, import, recover, backup, unlock, etc.
 */
router.use('/setup', setupRouter);

/**
 * Wallet vault backup and recovery endpoints
 * POST /v1/wallets/setup/register
 * POST /v1/wallets/vault/backup
 * GET  /v1/wallets/vault/retrieve/:walletId
 */
router.use('/', walletVaultRouter);

/**
 * Wallet session management (3 endpoints)
 * Connect/disconnect wallet, list active sessions
 */
// Disabled until implemented: these handlers returned empty or fabricated session data.
// router.use('/', sessionsRouter);

/**
 * Payment operations (17 endpoints)
 * Single payments, recurring, bill-split, vouchers, history, receipts
 */
router.use('/', paymentsRouter);

/**
 * Transfer operations (5 endpoints)
 * Send native currency, tokens, get history
 */
// Disabled until implemented: these handlers echoed a fake pending transfer and moved nothing.
// router.use('/', transfersRouter);

/**
 * Savings goals (3 endpoints)
 * Create goals, deposit, list
 */
// Disabled until implemented: these handlers returned fabricated savings goals.
// router.use('/', savingsRouter);

/**
 * Multi-signature operations (8 endpoints)
 * Create multisig, approve, reject, pending approvals
 */
// Disabled: these routes returned random addresses and stored nothing. Real treasury
// approvals live under /api/v1/daos/:daoId/treasury.
// router.use('/', multisigRouter);

/**
 * Deposit operations (8 endpoints)
 * Initiate deposit, check status, get limits, view history, webhook
 * Endpoint: /v1/wallets/deposits/*
 */
router.use('/deposits', depositsRouter);

/**
 * Withdrawal operations (8 endpoints)
 * Initiate withdrawal, verify 2FA, check status, get limits, view history, webhook
 * Endpoint: /v1/wallets/withdrawals/*
 * NOTE: All withdrawals require 2FA verification
 */
router.use('/withdrawals', withdrawalsRouter);

/**
 * Inflows operations (3 endpoints)
 * Shared stable-asset discovery, rates, providers
 * Referenced by: deposits and withdrawals sub-routers
 * Endpoint: /v1/wallets/inflows/*
 */
router.use('/inflows', inflowsRouter);

/**
 * Payment Rails Infrastructure (19 endpoints)
 * Gateway deposit/withdraw/verify, webhooks for all providers
 * Flutterwave, Paystack, Paychant, Kotani, M-Pesa, Airtel, Onramper
 * Endpoint: /v1/wallets/rails/*
 */
router.use('/rails', railsRouter);

/**
 * Payment Links (5 endpoints)
 * Create shareable payment links with QR codes and celo:// URIs
 * Endpoint: /v1/wallets/payment-links/*
 */
router.use('/payment-links', paymentLinksRouter);

/**
 * Invoices (7 endpoints)
 * Issue, send, and track invoices for payment
 * Full lifecycle: create, send, pay, list, archive
 * Endpoint: /v1/wallets/invoices/*
 */
router.use('/invoices', invoicesRouter);

/**
 * Escrow Services
 * Create, release, dispute escrows
 */
router.use('/escrows', escrowRouter);

/**
 * Transaction History
 * Get comprehensive wallet transaction history
 */
router.use('/transactions', transactionsRouter);

/**
 * Separate user-owned stablecoin onramp/offramp. Does not credit platform ledger balances.
 */
router.use('/self-custody-ramps', selfCustodyRampsRouter);

export default router;
