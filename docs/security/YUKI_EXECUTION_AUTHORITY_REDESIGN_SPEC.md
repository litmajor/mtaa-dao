# YUKI & MtaaDAO Execution-Authority Redesign Specification

> [!IMPORTANT]
> **Pre-Deployment Architectural Mandate:** MtaaDAO is not yet deployed. All financial paths under YUKI, NURU/MORIO/KWETU, and bot/strategy runners must be unified behind one enforceable **Execution Authority & Policy Layer** before any real exchange credential or on-chain signer is enabled.
>
> **Core Principle:** *An agent's (or endpoint's) ability to recommend, quote, simulate, or initiate an action never grants authority to sign, submit, or spend funds.*
>
> **Companion Audit:** See [YUKI_EXECUTION_AUDIT_REPORT.md](file:///c:/Users/kagua/repos/mtaa-dao/docs/security/YUKI_EXECUTION_AUDIT_REPORT.md) for the full route-by-route pre-deployment audit findings motivating this redesign.

### Locked Architectural Decisions

| Decision Area | Confirmed Standard | Enforcement Rule |
| :--- | :--- | :--- |
| **Unattended Automation** | **A — Scoped Delegation** | Allowed only via user-owned CEX keys (`canWithdraw = false`), authorized smart-contract session keys / allowance vaults, and an explicit user-approved **Mandate**. |
| **Personal EOA Signing** | **Interactive** | `prepare` → user wallet signs → backend verifies on-chain receipt (`getDecryptedPrivateKey` stays `501`). |
| **DAO Treasury Execution** | **Governance + Multisig + Timelock** | `proposals` → `proposalExecutionQueue` → `ChamaTreasury` quorum + timelock → `treasuryWithdrawalService` reconciliation. |
| **Mandate vs. Tx Approval** | **Strict Two-Layer Distinction** | A **Mandate** grants bounded delegated authority (assets, notional/daily caps, venues, expiry, revocation). Every **individual transaction** under a mandate still undergoes full per-tx policy validation (`ExecutionIntent` + oracle/slippage/budget lock). |
| **Simulated Endpoints** | **501 Quarantine (Local Dev Only)** | Return `501 NOT_IMPLEMENTED` in production/staging (and remove obsolete mock endpoints from production routers); permit simulation in local dev only when `FEATURE_ALLOW_SIMULATION=true`, with zero real settlement/ledger writes. |
| **Read-Only Market Data** | **Public, Rate-Limited** | Keep market discovery, prices/charts, public DEX quotes, and protocol metadata public behind Redis rate limiting (safe degraded fallback allowed for public reads); require auth + ownership/DAO checks for all portfolio, strategy, account, and DAO analytics routes. Financial mutations fail closed if Redis is unavailable. |

---

## Executive Architectural Diagnosis

Code-level inspection establishes that MtaaDAO currently operates **two incompatible execution models side by side**:

1. **Non-Custodial Core (Partially Built for Wallets & DAO Treasuries):**
   - Personal wallets ([wallet-generation-service.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/services/wallet-generation-service.ts#L1-L25), [L697-L706](file:///c:/Users/kagua/repos/mtaa-dao/server/services/wallet-generation-service.ts#L697-L706)) forbid server-side private key storage (`getDecryptedPrivateKey` throws `501 NOT_IMPLEMENTED`) and bind time-bounded PIN sessions via SHA-256 hashed tokens ([wallet-session-service.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/services/wallet-session-service.ts#L1-L100)).
   - DAO treasuries ([treasurySignerService.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/services/treasurySignerService.ts#L7-L15), [treasuryWithdrawalService.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/services/treasuryWithdrawalService.ts#L1-L18), [treasuryMultisigService.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/services/treasuryMultisigService.ts#L27-L99)) follow a **prepare → client-sign → verify-on-chain → idempotent reconcile** workflow anchored in `ChamaTreasury` and `financial_operations` ([financialOperationService.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/services/financialOperationService.ts#L1-L100)).
2. **Legacy Custodial & Fragmented YUKI/Agent Paths (Bypass Everything Above):**
   - YUKI routes ([dex.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/routes/v1/yuki/dex.ts), [execute.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/routes/v1/yuki/execute.ts), [routing.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/routes/v1/yuki/routing.ts), [orders.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/routes/v1/yuki/orders.ts), [bridge.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/routes/v1/yuki/bridge.ts), [staking.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/routes/v1/yuki/staking.ts), [algo.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/routes/v1/yuki/algo.ts)) invoke server-held hot keys (`STRATEGY_EXECUTOR_PRIVATE_KEY`, `BRIDGE_PRIVATE_KEY`, `SWAP_PRIVATE_KEY`) and global platform CCXT keys (`ccxtService.ts`), have mismatched/missing auth and IDOR checks, fall back to mock/DB-only state on failure, and bypass `financial_operations`.
   - Agent execution (`morio.ts` → `kwetuService.ts` → `pendingActionService` → `KwetuCore` → `TreasuryOperationExecutor` → `gatewayAggregator.executeSwap`) uses non-atomic Redis consumption and checks only `daoMemberships` existence before spending via `STRATEGY_EXECUTOR_PRIVATE_KEY`, bypassing [agentProposalService.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/services/agentProposalService.ts#L37-L73), DAO governance (`proposals` / `proposalExecutionQueue`), and `ChamaTreasury` multisig.

This specification resolves the structural split by making the **Execution Authority & Policy Gateway** the single mandatory choke point for all financial mutations across DEX, CEX, bridge, staking, strategies, and agents.

```mermaid
flowchart TD
    U["Human User / DAO Member"] --> AUTH["Unified Auth + CSRF + Identity Normalization"]
    A["Agents (NURU / MORIO / KWETU / Bots)"] -->|"Propose Only (No Sign/Spend Capability)"| PROP["agent_proposals / ExecutionIntent"]
    PROP -->|"Human or DAO Approval Required"| AUTH
    AUTH --> INTENT["ExecutionIntent (Immutable Canonical Payload)"]
    INTENT --> POLICY["Unified ExecutionPolicyEngine (AuthZ + Tenancy + Limits + Risk + Idempotency)"]
    POLICY -->|"Denied"| DENY["Reject + Immutable Audit Log"]
    POLICY -->|"Approved"| LIFECYCLE["financial_operations State Machine"]
    LIFECYCLE --> CUSTODY{"Custody & Signer Router"}
    CUSTODY -->|"Personal On-Chain"| CLIENT_P["Prepare Unsigned Calldata -> User Wallet Sign -> Chain Verify"]
    CUSTODY -->|"DAO Treasury On-Chain"| CLIENT_D["proposalExecutionQueue -> ChamaTreasury Multisig -> Chain Verify"]
    CUSTODY -->|"User CEX (Scoped API Key)"| CEX_E["CEXOrderExecutor via Single Vault + Order Idempotency"]
    CUSTODY -->|"Platform Relayer (Gas/Bridge Relay Only)"| RELAY["Bounded Relayer Policy + Source Receipt Proof"]
    CLIENT_P --> RECON["Confirmation & Reconciliation Workers"]
    CLIENT_D --> RECON
    CEX_E --> RECON
    RELAY --> RECON
```

---

## 1. Authority Boundaries

Every principal in MtaaDAO is assigned strict **Initiate**, **Approve**, and **Execute** capabilities per custody scope. No caller—human or agent—may collapse these roles unless acting exclusively on their own verified personal asset with fresh explicit authorization.

### 1.1 Canonical Identity & Authentication Normalization (Prerequisite)

Before evaluating authority, every authenticated request MUST resolve a single canonical principal object—eliminating the current split between [server/auth.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/auth.ts#L193-L196) (`req.user.id` + `req.user.claims.sub`), [server/middleware/auth.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/middleware/auth.ts#L70-L76) (`req.user.id`, no `.claims`), and [server/middleware/rbac.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/middleware/rbac.ts#L137) (`req.user?.userId || req.user?.claims?.sub`):

```typescript
export interface ExecutionPrincipal {
  principalType: 'user' | 'dao_signer' | 'agent' | 'system_worker';
  userId: string | null;           // Verified users.id (UUID) for human-initiated or human-approved actions
  agentId?: 'nuru' | 'morio' | 'kwetu' | 'trading_bot';
  delegatedByUserId?: string;      // Required whenever an agent acts on behalf of a user/DAO
  daoId?: string;
  daoRole?: 'owner' | 'admin' | 'manager' | 'rebalancer' | 'elder' | 'secretary' | 'member';
  globalRoles: string[];
  authMethod: 'jwt_bearer' | 'cookie_csrf' | 'internal_hmac';
  walletSessionId?: string;        // Verified via x-wallet-session (SHA-256 hash lookup in walletSessions)
  stepUp2FAVerifiedAt?: Date;      // Required for CEX execution, key binding, high-value approvals
}
```

**Mandatory Rule:** Deprecate reading `req.user.claims.sub` or `req.user.userId` in routes/middleware. All middlewares (`authenticate` in [server/auth.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/auth.ts), `authenticateToken` in [server/middleware/auth.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/middleware/auth.ts), `requireRole`/`requireDAORole` in [server/middleware/rbac.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/middleware/rbac.ts)) must populate and read one normalized `req.principal`.

### 1.2 Principal × Scope Capability Matrix

| Principal | Read Market / Analytics | Initiate (`ExecutionIntent` / Proposal) | Approve / Cosign | Execute / Submit Settlement | Credentials / Keys Accessible |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **User (Personal Scope)** | Allowed | Own personal swaps, bridges, CEX orders, strategies, alerts | Own intents via PIN (`x-wallet-session`), 2FA, & wallet signature | **Yes, for own assets only:** signs on-chain txs client-side; triggers own `cex_credentials` trades | Zero on-chain private keys; own scoped CEX credentials via `CEXVault` only at execution boundary |
| **DAO Member (`member`, `secretary`)** | Allowed (DAO-scoped) | Draft governance proposals / suggest trades (`agent_proposals` or `proposals`) | Vote on governance proposals (subject to quorum/eligibility) | **Never** directly for DAO treasury or vault assets | None |
| **DAO Privileged (`elder`, `manager`, `rebalancer`, `admin`, `owner`)** | Allowed (DAO-scoped) | Propose treasury/rebalance withdrawals into `proposalExecutionQueue` / `ChamaTreasury` | Cosign `treasury_multisig_transactions` / `ChamaTreasury.confirmProposal` | Submit client-signed `executeProposal` **only** after multisig threshold + timelock expire | Own client wallet key only; **no** server hot key, **no** platform CEX key |
| **NURU** (Intelligence & Risk Agent) | Allowed (read-only feeds, portfolio snapshots) | Create advisory **recommendations / analysis** only; may draft `agent_proposals` (`status = PENDING`) | **Never** | **Never** (zero access to `ExecutionEngine`, wallets, or `ccxtService`) | None (read-only RPC/market data only) |
| **MORIO** (Conversational Orchestrator) | Allowed (user/DAO-scoped read with caller auth) | Create `agent_proposals` or unsigned **preview/quote** payloads (`ExecutionIntent` in `awaiting_authorization`) | **Never** (must present typed summary + intent ID to human UI for explicit approval) | **Never** (must not pass `pendingAction` straight to `kwetu.execute`) | None |
| **KWETU** (DAO/Treasury Operations Agent) | Allowed (DAO state, reconciliation, treasury balances) | Prepare unsigned `ChamaTreasury` calldata (`treasurySignerService.prepare`) or CEX/DEX `ExecutionIntent` linked to an **already-approved** proposal | **Never** | **Bounded Execution Only:** may submit *only* an `authorized`, non-expired, policy-checked `ExecutionIntent` whose human/DAO cryptographic approval is verified in DB/chain—and **never** using a shared `STRATEGY_EXECUTOR_PRIVATE_KEY` for user/DAO spend | Strictly isolated per-intent delegated signer / scoped API key or relayer contract call—never raw user/DAO custody keys |
| **Automated Strategy / Trading Bot (`trading_bot`)** | Allowed | Generate candidate signals (`bot_executions` / `yuki_algo_jobs`) within an active **ExecutionMandate** | **Pre-authorized Mandate Only** (bounded user-signed / DAO-approved mandate specifying assets, max trade size, daily notional cap, expiry, permitted venues, and instant kill switch); **does not bypass per-tx policy checks** | **Scoped Delegate Only:** may execute inside user-owned `cex_credentials` (`canWithdraw = false`) or an explicitly authorized on-chain session-key/allowance vault bounded by the mandate; **halted immediately** on kill switch, expiry, or limit breach | Scoped `credential_id` or session-key allowance owned by mandate creator; zero access to platform hot keys or user EOAs |

### 1.3 Enforcing `Recommendation ≠ Authority to Spend` on Agents

1. **Eliminate direct agent-to-executor buses:** Remove `KwetuCore`'s direct subscription to `MessageType.EXECUTION_REQUEST` on `AgentCommunicator` ([server/core/kwetu/index.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/core/kwetu/index.ts)) as an unverified execution path. Inter-agent messages may only enqueue `agent_proposals` (`PENDING`) or unsigned `ExecutionIntent` drafts (`initiated`).
2. **Replace `pendingActionService` Redis handoff with durable DB approvals:** `morio.ts` → `kwetuService.safeExecuteAction` currently deletes a Redis token non-atomically and checks only `daoMemberships` membership. Under the redesign:
   - Agent drafts an immutable `ExecutionIntent` (bound to `proposedByAgent`, `targetScope` = `user:{id}` or `dao:{id}`, `initiatorUserId`, exact `assetIn`, `assetOut`, `amountIn`, `recipient`, `venue`, `maxSlippageBps`, `quoteExpiresAt`).
   - Approval requires **either**:
     - **Personal scope:** explicit human confirmation by `initiatorUserId === principal.userId` + active `walletSessionId` (PIN) + 2FA for CEX/high-value + client signature if on-chain.
     - **DAO scope:** approved governance `proposalExecutionQueue` row (`settlement_pending`) AND `ChamaTreasury` multisig quorum + timelock expiry verified on-chain.
3. **Zero free-form NL-to-execution:** Natural language parsed by MORIO/NURU must serialize into a typed Zod-validated `ExecutionIntent` DTO. Unrecognized parameters, substituted recipients, or modified amounts invalidate the approval hash (`intentDigest = SHA-256(canonicalJson(intentParams))`).

---

## 2. Unified Execution Policy Layer

All financial execution paths—whether invoked from `/api/v1/yuki/*`, `/api/v1/daos/:daoId/treasury/*`, `/api/v1/wallets/*`, `/api/exchanges/*`, `/api/smart-router/*`, bots, or workers—must pass through a single **Execution Policy Engine (`ExecutionPolicyService.authorizeAndPrepare`)** before any transaction is constructed, any CEX order is transmitted, or any bridge transfer is initiated.

### 2.1 Fail-Closed Policy Contract & Mandate vs. Transaction Approval Separation

The current [server/services/swapRiskGate.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/services/swapRiskGate.ts) runs only on selective routes and must be superseded by a mandatory, **fail-closed** policy gate. If any dependency (price oracle, whitelist lookup, chain RPC, exposure store, Redis lock) is unavailable or returns stale data (`priceAgeMs > maxOracleAgeMs`), the policy verdict is **DENY**.

**Mandatory Authorization Distinction (`ExecutionMandate` vs. `ExecutionApproval`):**
The Execution Policy Engine MUST evaluate **authorization source** explicitly as one of two distinct types—never treating an approved mandate as unlimited or unverified spending authority:

1. **`ExecutionMandate` (Bounded Delegated Authority):**
   - Created explicitly by user (2FA + PIN session / signature) or DAO governance (multisig + timelock) for unattended bots, TWAP/algo slices, or allowance vaults.
   - Binds hard bounds: `allowedCustodyScope` (`credentialId` or smart-contract `vault/sessionKey` address—**never** raw personal EOAs), `allowedAssets`, `allowedVenues`, `maxSingleTradeUSD`, `dailyNotionalCapUSD`, `expiresAt`, and `revokedAt` / `killSwitchActive`.
   - Grants **eligibility** for an agent/bot to submit matching `ExecutionIntent`s—each individual execution still requires full Stage 1–7 policy checks, live oracle sanity, slippage bounds, and an atomic `SELECT ... FOR UPDATE` deduction from the mandate's remaining daily budget.
2. **`ExecutionApproval` (Individual Transaction Approval):**
   - Single-use authorization strictly bound to one `intentDigest` (`SHA-256(canonical scope + params + expiry)`).
   - Required for all personal EOA swaps/bridges (client wallet signature + PIN/2FA), all non-mandate CEX orders (explicit confirmation + 2FA/PIN), and all DAO treasury executions (`proposalExecutionQueue` + `ChamaTreasury` multisig quorum + timelock).

```typescript
export type ExecutionDomain = 'dex_swap' | 'cex_order' | 'bridge_transfer' | 'staking' | 'strategy_rebalance';
export type CustodyScope =
  | { type: 'personal_wallet'; userId: string; walletId: string; address: string; chainId: number }
  | { type: 'personal_session_vault'; userId: string; vaultAddress: string; sessionKeyId: string; chainId: number }
  | { type: 'personal_cex'; userId: string; credentialId: string; exchange: string }
  | { type: 'dao_treasury'; daoId: string; multisigAddress: string; chainId: number; proposalId: string };

export type AuthorizationArtifact =
  | {
      mode: 'individual_approval';
      approvalId: string;
      approvedByUserId: string;
      intentDigest: string;          // Single-use lock to exact transaction payload
      walletSessionId?: string;
      clientSignature?: string;
      daoProposalId?: string;
    }
  | {
      mode: 'mandate_delegation';
      mandateId: string;
      grantedByUserId: string;
      allowedAssets: string[];
      allowedVenues: string[];
      maxSingleTradeUSD: string;
      dailyNotionalCapUSD: string;
      expiresAt: Date;
      revokedAt: Date | null;
    };

export interface ExecutionIntent {
  id: string;                      // UUID
  idempotencyKey: string;          // Caller-provided or deterministic canonical key (required on all writes)
  domain: ExecutionDomain;
  scope: CustodyScope;
  authorization: AuthorizationArtifact;
  initiator: ExecutionPrincipal;
  params: {
    chainId?: number;
    destChainId?: number;
    exchange?: string;
    tokenIn: string;
    tokenOut?: string;
    amountIn: string;              // Exact decimal string (never IEEE-754 float for amounts)
    minAmountOut?: string;
    price?: string;
    orderType?: 'market' | 'limit' | 'stop_loss' | 'take_profit' | 'trailing_stop';
    side?: 'buy' | 'sell';
    recipientAddress: string;      // Explicitly validated against custody scope
    slippageBps: number;
    quoteId?: string;
    quoteExpiresAt?: Date;
    deadlineUnix?: number;
  };
  intentDigest: string;            // SHA-256 of canonical scope + params + expiry
}
```

### 2.2 Sequential Policy Checks (Must All Pass Before `authorized`)

| Stage | Check | DEX Rules | CEX Rules | Bridge Rules |
| :--- | :--- | :--- | :--- | :--- |
| **1. Principal & Session** | Authenticated normalized `req.principal`; CSRF validated for cookie auth | `userId` matches `wallets.userId` (`isActive = true`) or `daoMemberships` privileged signer | `userId` matches `cex_credentials.user_id` (`is_active = true`); 2FA/PIN verified | Source & dest wallet ownership verified or approved DAO proposal linked |
| **2. Tenancy & Recipient Lock** | Verify `scope` isolation & prevent fund redirection | **Recipient Lock:** `recipientAddress` MUST equal caller's verified `wallets.address` or DAO `multisigAddress` (or approved `treasury_whitelist` entry for DAO disbursements). Arbitrary third-party `recipientAddress` is **DENIED** on DEX swaps/batches. | Trades settle strictly inside `credentialId` sub-account; **withdrawals disabled** unless explicit whitelisted withdrawal policy exists. | `recipientAddress` on destination chain MUST match owner's registered wallet in `wallet_networks` or DAO destination address in `cross_chain_proposals`. |
| **3. Feature, KYC & Tier Gates** | Enforce feature flags, KYC tier, and subscription quotas server-side | Advanced mode (`users.is_advanced_mode` / real column, not broken `advanced_mode_enabled`), DAO freeze check (`TreasuryService.isFrozen`) | User CEX trading tier + exchange live/sandbox isolation (`is_sandbox` must match environment allowlist) | Supported chain-pair & bridge protocol allowlist (non-stubbed adapters only) |
| **4. Registry & Venue Allowlist** | Reject unknown tokens, chains, routers, exchanges | Token validated against [shared/tokenRegistry.ts](file:///c:/Users/kagua/repos/mtaa-dao/shared/tokenRegistry.ts) (reject placeholder `0x000...` unless native sentinel); chain validated against [shared/chainRegistry.ts](file:///c:/Users/kagua/repos/mtaa-dao/shared/chainRegistry.ts); router address pinned per chain (no arbitrary calldata targets) | Exchange & market validated against `ccxtService.loadMarkets(exchange)`; order meets `limits.amount.min/max`, `limits.cost.min`, and precision rules via `amountToPrecision` / `priceToPrecision` | Source & destination chains + token bridge mapping validated; relayer/bridge contract address pinned |
| **5. Slippage, Quote & Oracle Integrity** | Prevent stale quotes, MEV extraction, oracle drift | Quote timestamp `< 30s`; `slippageBps <= maxAllowedBps` (e.g., 100 bps personal, 50 bps DAO unless governance override); DEX quote compared against independent oracle (`priceOracle`) within `maxPriceImpactBps`; block simulation (`eth_call`) must succeed | Limit/stop price sanity check vs live orderbook mid-price (`maxDeviationPct`); fat-finger band enforced; no fallback to synthetic price | Bridge fee + destination gas + min received amount (`minAmountOut`) verified; quote freshness enforced |
| **6. Exposure & Value Limits** | Per-tx, daily rolling, and portfolio concentration caps | Personal: `walletSecuritySettings` / KYC limit (`transaction_limit_tracking`). DAO: `evaluateTransferLimits` ([treasuryValidationService.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/services/treasuryValidationService.ts#L88)) against `treasury_limits` (`singleTransferMaxUSD`, `dailyCapUSD`, `dailyCapPercentage`, `monthlyCapUSD`) | Sum **reserved open order notional + live exchange balance exposure** via Redis + DB ledger (never unauthenticated global `ccxtService.getBalances`) | Single-bridge cap + cross-chain daily outflow cap per user/DAO; high-value threshold (`checkAmountThreshold`) |
| **7. Governance & Cosignature Gate** | Verify approval artifacts match `intentDigest` | DAO: `proposalExecutionQueue` (`settlement_pending`) + `ChamaTreasury` proposal ID & `executableAfter <= now` | DAO CEX/bot strategies (if ever enabled) require governance-approved strategy mandate | Cross-chain DAO action requires both `cross_chain_proposals` approval & destination verification policy |

**Crucial Enforcement Invariant:** Policy evaluation creates an immutable `policy_evaluation_snapshot` JSON inside `financial_operations` / `financial_operation_events`. Downstream executors (`DEX`, `CEX`, `Bridge`) **must reject any call lacking a valid, non-expired `authorized` `financialOperationId` and matching `intentDigest`**.

---

## 3. Custody & Key Isolation Model

MtaaDAO must maintain **four strict custody domains** that never share private keys, API credentials, or database tables:

| Custody Domain | Authoritative Custodian | Signing Mechanism | Storage / Secrets Rule | Permitted Operations | Explicitly Forbidden |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **1. Personal User Wallets** (`personal` EOAs) | **User (Non-Custodial)** | Interactive only: client wallet / WalletConnect signs typed EIP-712 / calldata prepared by backend; session unlocked via `walletSessions` PIN hash (`x-wallet-session`) | Public addresses & `chainIds` in `wallets` + `wallet_public_keys` + `wallet_networks`. **Zero server private keys** (`getDecryptedPrivateKey` stays disabled/`501`) | Interactive personal swaps (`prepare` → user sign → verify receipt), personal staking, personal bridges | Server signing personal EOA swaps (`STRATEGY_EXECUTOR_PRIVATE_KEY` / `SWAP_PRIVATE_KEY`); unattended automation on raw personal EOAs |
| **1b. Delegated Smart-Contract Vaults / Session Keys** | **User Contract (Scoped Non-Custodial)** | Explicitly user-deployed/authorized allowance vault or session-key contract enforcing hard on-chain token, target-router, and spend caps | Vault/session-key policy + `ExecutionMandate` stored in DB; optional ephemeral session signer isolated per mandate, capped by contract allowance | Bounded automated rebalances / TWAP slices strictly inside on-chain + mandate limits | Unbounded approval (`MaxUint256` to arbitrary routers), bypassing mandate caps, or sharing keys across users |
| **2. Personal Exchange Accounts** (`cex_credentials`) | **User-Delegated Custodial Authority** *(Distinct Custody Risk)* | Backend decrypts user API key **only inside `CEXOrderExecutor`** via unified envelope encryption (`MASTER_ENCRYPTION_KEY` / KMS). Treated explicitly as delegated custodial exchange risk, never non-custodial | **Single canonical credential store** (`cexCredentialRepository.ts` AES-256-GCM; deprecate `cexCredentialManager.ts` libsodium). Enforce `canTrade = true`, **`canWithdraw = false`** verified on bind + pre-trade | Manual or mandate-bounded automated spot/authorized trading inside user's `credential_id` sub-account; balance & order sync | Sharing platform `BINANCE_API_KEY` env vars with user routes; enabling withdrawal permissions on trading keys; falling back to global keys |
| **3. DAO Treasury Funds** (`dao`, `treasury` / `ChamaTreasury` Safe) | **DAO Multisig Signers + On-Chain Contract** | `treasurySignerService.prepare` constructs `ChamaTreasury` calldata (`proposeWithdrawal`, `confirmProposal`, `executeProposal`); registered DAO signers sign from their own wallets; backend verifies receipt & events | On-chain contract holds funds; `dao_treasury_deployments`, `multisig_wallets`, `multisig_signers`, `treasury_limits`, `treasury_whitelist` track authority | Governance-approved disbursements, DAO treasury swaps/rebalances wrapped as `ChamaTreasury` / `Vault` transactions executed via multisig quorum + timelock | Server EOA (`STRATEGY_EXECUTOR_PRIVATE_KEY` or `CELO_MAINNET_PRIVATE_KEY`) unilaterally moving DAO treasury funds or swapping DAO assets |
| **4. Platform Operational & Relayer Wallets** (`PLATFORM_PRIVATE_KEY`, `BRIDGE_PRIVATE_KEY`, fee/deployment wallets) | **Platform Infrastructure (HSM/KMS-backed)** | Dedicated single-purpose relayer/factory wallets with strict on-chain allowlists & minimum hot float | Separate key per duty (e.g., treasury factory deployment, verified message relaying); never shared across user swap/bridge execution; never holds user funds | Paying deployment gas (`treasuryDeploymentService`), relaying **cryptographically verified** cross-chain proofs (`BridgeProtocol`), or settling bounded platform fee sweeps | Acting as a multi-tenant execution wallet for `/api/v1/yuki/dex/*`, `/swap/batch`, `/execute/move`, or agent `kwetu` swaps |

### 3.1 Eliminating Current Custody Hazards
- **Deprecate & remove from user/DAO execution paths:** `STRATEGY_EXECUTOR_PRIVATE_KEY` (`dexRoutingExecution.production.ts:165`), `SWAP_PRIVATE_KEY` (`crossChainSwapService.ts:379`), generic `PRIVATE_KEY` (`payout-worker.ts`, `gatewayService.ts`, `routes/yuki.ts`), and global CCXT keys (`ccxtService.ts:136-137` for user trades).
- **Consolidate CEX credential encryption:** Migrate everything onto `CEXCredentialRepository` + AES-256-GCM (`server/utils/encryption.ts` with authenticated AAD bound to `userId:credentialId:exchange`), remove `CEXCredentialManager` (`libsodium`) dual-path, and mask/omit secrets in all error logs and responses.
- **Separate CEX `sandbox` vs `mainnet` keys:** Add an explicit `environment: 'sandbox' | 'production'` column check so sandbox credentials cannot be invoked in production mode and production credentials cannot run in staging/test environments.

---

## 4. Canonical Execution Lifecycle & State Machine

Every financial operation—DEX swap, CEX order, bridge transfer, staking action, or DAO rebalance—must create a parent `financial_operations` record ([shared/schema.ts](file:///c:/Users/kagua/repos/mtaa-dao/shared/schema.ts#L1288), [financialOperationService.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/services/financialOperationService.ts#L14-L100)) using the existing transition rules in [financialOperationState.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/services/financialOperationState.ts#L3-L13) (`initiated → awaiting_authorization → authorized → settlement_pending → settled → accounting_pending → completed`, plus `failed` and `reconciliation_required`).

### 4.1 Five-Stage Lifecycle Contract

| Stage | `financial_operations.status` | Responsibility | Authoritative Artifact Produced | Failure / Timeout Handling |
| :--- | :--- | :--- | :--- | :--- |
| **1. Intent & Quote** | `initiated` | Build immutable `ExecutionIntent`, fetch live quote / market rules, compute `intentDigest`, persist `idempotencyKey` | `financialOperations` row + domain child row (`dex_swaps` / `limit_orders` / `bridge_transfers` / `treasury_withdrawals`) in `initiated` | Expired quote auto-transitions to `failed`; no external call allowed |
| **2. Authorization & Policy** | `awaiting_authorization` → `authorized` | `ExecutionPolicyService` checks principal, custody scope, allowlists, limits, oracle sanity, and verifies human PIN/2FA/wallet-sig or DAO governance+multisig | Immutable `financialOperationEvents` (`type: 'policy_authorized'`) with `policySnapshot` & `approverRef` | Policy denial transitions to `failed` + emits `audit_logs` denial event; DAO proposals expire after `multisigWindowDays` |
| **3. Execution / Submission** | `settlement_pending` | **Non-custodial (DEX / DAO):** return unsigned prepared tx (`to`, `data`, `value`, `chainId`, `nonce`, `deadline`) for user/signer broadcast; persist submitted `txHash`.<br>**Custodial CEX:** acquire Redis + DB lock, submit order via scoped `credentialId` with `clientOrderId = operationId`.<br>**Bridge:** submit/verify source lock tx | `externalReference` (`txHash` or `exchangeOrderId` / `clientOrderId`) persisted **before** or **atomically upon** external ack | Submission timeout or ambiguous network response transitions to **`reconciliation_required`** (never blind retry without exchange/chain lookup!) |
| **4. Confirmation & Finality** | `settlement_pending` → `settled` | **On-Chain DEX/DAO:** poll RPC receipt, verify `status === 1`, verify `to` contract, parse `Transfer`/`Swap`/`ProposalExecuted` logs matching `recipientAddress` & `minAmountOut`, wait `N >= requiredConfirmations` (e.g., Celo `>= 3`, Ethereum `>= 12`, Arbitrum/Optimism finality policy).<br>**CEX:** poll `fetchOrder(exchangeOrderId)` / `fetchMyTrades` until `closed` (filled) or `canceled`/`expired`/`rejected`.<br>**Bridge:** verify BOTH source finality AND destination receipt/mint event | Verified settlement proof JSON (`blockNumber`, `blockHash`, `actualAmountIn`, `actualAmountOut`, `feePaid`, `fillPrice`) | Revert on-chain, order rejection, or destination bridge stall after SLA → `reconciliation_required` or `failed`; partial fills recorded with exact `filledQty` (never marked `100%` filled) |
| **5. Accounting & Reconciliation** | `settled` → `accounting_pending` → `completed` | Post double-entry ledger updates (`platformLedgerTransactions` / `walletTransactions` / `vaultTransactions` / `portfolioPositions`), mark `proposalExecutionQueue` completed, clear locks | Balanced accounting entries + `completed` status | Periodic `treasuryReconciliationJob` & new `yukiReconciliationWorker` compare on-chain/CEX balances vs ledger and open `financial_reconciliation_findings` on drift |

### 4.2 Closing Specific Settlement Truth Gaps Found in Audit
- **501 Quarantine & Removal of Simulated Execution Paths:** Routes and services that simulate execution (`/execute/flash-loan`, `/execute/move`, `staking.ts` with `0x000...` `MTAA_ADDRESS`, `dexRoutingExecution.ts` mock path, `rebalancing.ts` simulated rebalance) MUST:
  - Return **`501 NOT_IMPLEMENTED`** in production and staging (disabled unless staging controlled testing explicitly enables it, and removed from the production router mount wherever obsolete/practical—`501` is a safety boundary, not a substitute for removing dead code).
  - Permit simulation in local development **only** when `FEATURE_ALLOW_SIMULATION=true`.
  - **Never** create real-looking settlement rows (`wallet_transactions`, `vault_transactions`, `financial_operations` with `status = 'completed'`), fake `Math.random()` transaction hashes, or wallet balance credits—even when simulation is enabled locally.
- **No synthetic fallback on exchange failure:** Remove the silent fallback in [server/routes/v1/yuki/orders.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/routes/v1/yuki/orders.ts) that records a fake local DB order when CCXT placement fails.
- **Close/cancel must reconcile externally:** `DELETE /orders/:id` and position-close endpoints must call `ccxt.cancelOrder` / counter-order on the **specific user's `credentialId`** and confirm exchange state before marking DB status `cancelled` or `closed`.
- **Replace in-memory active state:** Eliminate `CEXOrderExecutor.activeOrders` Map ([cexOrderExecutor.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/services/cexOrderExecutor.ts#L380-L440)) and in-memory `ALERTS` ([alerts.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/routes/v1/yuki/alerts.ts)); persist active conditional orders (`limit_orders` / `execution_orders`) in PostgreSQL and drive triggers from durable BullMQ/DB workers.

---

## 5. Failure Handling, Idempotency, Concurrency & Audit Trails

### 5.1 Atomic Idempotency (Replacing Broken & Split Stores)

Currently, `orderIdempotencyRepository` ([orderIdempotencyRepository.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/repositories/orderIdempotencyRepository.ts#L56-L149)) generates non-deterministic keys (`Date.now()` fallback) and lacks atomic lock acquisition, while `routing.ts` wraps `ccxtService.placeMarketOrder` in `withRetry(2)` with zero idempotency—creating double-spend/double-order risk on transient network errors.

**Unified Idempotency Standard:**
1. **Acquire atomic lock first:** Every execution entrypoint MUST require a caller-supplied `Idempotency-Key` header (or deterministic `operationKey = SHA-256(scope + intentDigest + timeBucket)` for scheduled bots) and acquire the lock via [SharedIdempotencyManager.startProcessing](file:///c:/Users/kagua/repos/mtaa-dao/server/services/sharedIdempotencyManager.ts#L19-L60) (`INSERT ... ON CONFLICT DO NOTHING` + `SELECT ... FOR UPDATE`).
2. **Verify payload equality on replay:** As already enforced in [financialOperationService.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/services/financialOperationService.ts#L64-L81) (`assertSameIdempotentRequest`), reusing an `idempotencyKey` with different amount, asset, recipient, or venue MUST fail immediately with `409 IDEMPOTENCY_CONFLICT`.
3. **Pass idempotency downstream:**
   - **CEX:** pass `clientOrderId = financialOperationId` (exchange-compatible 32-char UUID/hex) to CCXT `createOrder` so retries never create duplicate exchange orders.
   - **DEX / Non-custodial:** bind `preparedNonce` + `deadline` + `txHash` to `financialOperations`; compare-and-swap transitions (`WHERE status = expectedStatus`) prevent concurrent workers from double-finalizing.
   - **OrderIdempotencyRepository unification:** Migrate `order_idempotency_keys` lookup/insert to atomic `INSERT ... ON CONFLICT (exchange, idempotency_key) DO UPDATE/SELECT FOR UPDATE`, remove `Date.now()` fallback from `generateIdempotencyKey`, and fail fast if no key is provided.

### 5.2 Distributed Locking & Multi-Worker Safety

MtaaDAO's Redis setup and workers must enforce multi-process concurrency invariants:
- **Per-Scope Mutex:** Before reserving balance or placing an order/nonce, acquire a Redis distributed lock (`Redlock` / `SET key token NX PX 30000` with Lua compare-and-delete release) keyed by:
  - CEX: `lock:exec:cex:{credentialId}:{symbol}` (prevents concurrent strategies/bots from overspending available exchange balance).
  - Personal/DAO On-Chain Nonce/Proposal: `lock:exec:chain:{chainId}:{address}` or `lock:dao:proposal:{daoId}:{proposalId}`.
- **Database `SELECT ... FOR UPDATE` on ledger/exposure reservation:** Exposure limits (`dailySpentUSD`, `reservedBalance`) must be debited inside a PostgreSQL transaction before external submission and released/adjusted atomically upon settlement or failure.
- **Differentiated Redis Failure Behavior (Fail-Closed Mutations vs. Safe Degraded Public Reads):**
  - **Financial mutations, mandate executions, exposure reservations, and credential operations MUST fail closed (`503`)** if Redis is unreachable—never falling back to per-process Node `Map` state (replacing in-memory `express-rate-limit` in [algo.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/routes/v1/yuki/algo.ts) and memory fallbacks in [rateLimiter.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/middleware/rateLimiter.ts)).
  - **Public read-only market/discovery endpoints** (token discovery, public prices/charts, public DEX quotes, protocol metadata) may use a safe degraded in-memory rate-limit fallback when Redis is unavailable so public market reads do not silently brick.

### 5.3 Retries, Partial Execution & Crash Recovery

| Failure Scenario | Required System Behavior | Forbidden Behavior |
| :--- | :--- | :--- |
| **Network timeout during CEX `createOrder`** | Transition `financialOperation` to `reconciliation_required`. Recovery worker queries `fetchOrderByClientOrderId` / `fetchOpenOrders` using `clientOrderId`. Only transition to `failed` once exchange confirms order does not exist. | Blindly retrying `placeMarketOrder` without `clientOrderId` (`withRetry(2)` bug in `routing.ts`) |
| **Process crash after user/relayer broadcasts tx** | Watchers (`treasuryWithdrawalService` / `yukiSettlementWorker`) scan `settlement_pending` & `reconciliation_required` rows on startup and interval, polling `getTransactionReceipt` + event logs by `txHash` or contract proposal ID. | Leaving row stuck in `pending` forever or marking `completed` at broadcast time |
| **On-chain swap reverts (`status === 0`) or slips** | Transition to `failed`, release reserved exposure/budget, record gas spent if platform relayer, notify user; **zero** balance credit. | Marking swap `completed` based on quote |
| **CEX Partial Fill (`filled > 0 && remaining > 0`)** | Record exact `filledAmount`, `avgPrice`, `fee`, and status `partially_filled` (`settlement_pending`). Only settle realized filled notional into portfolio/P&L; keep remaining quantity tracked until `closed` or explicitly canceled. | Setting `realizedPnl = closeResult.average` or assuming 100% fill |
| **Bridge stuck after source lock** | Keep `bridge_transfers` + `financialOperations` in `settlement_pending` / `reconciliation_required`; allow idempotent status inspection & retry/claim **only** by verified owner/DAO signer after verifying destination state has no existing mint/release. | Unauthenticated `/transfer/:id/retry` or trusting client-submitted `quote` / `destTxHash` |
| **Multi-step / TWAP / Batch / Strategy failure** | Each leg creates a child `financialOperationLink` under a parent batch operation. Leg failures trigger configured policy (`halt_and_reconcile` or `compensate_remaining`); TWAP (`yuki_algo_jobs`) must execute via durable BullMQ worker with bounded `chunks <= 100`, kill switch check per chunk, and per-chunk idempotency keys. | Unbounded `for` loops inside HTTP request lifecycle or orphan `yuki_algo_jobs` rows with no worker |

### 5.4 Immutable Audit Trail & Observability

- **Mandatory Audit Events:** Every `ExecutionIntent` creation, policy denial, approval/rejection, submission, confirmation, partial fill, reconciliation mismatch, and kill-switch activation MUST emit an append-only row to `audit_logs` ([auditConsolidated.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/services/auditConsolidated.ts#L11-L60)) **and** `financial_operation_events`, recording:
  - `correlationId` / `financialOperationId` / `intentDigest`
  - `actorPrincipalType`, `userId`, `agentId` (if any), `daoId` (if any)
  - `custodyScope` (`walletId` / `credentialId` / `multisigAddress`), `chainId` / `exchange`
  - `policyVerdict` & limit snapshot (never raw API keys, private keys, PINs, or session tokens)
- **Redaction Guard:** Structured logger middleware must redact `apiKey`, `apiSecret`, `passphrase`, `privateKey`, `x-wallet-session`, and encrypted blobs before logging errors or audit metadata.

---

## 6. Staged Pre-Deployment Migration Plan

Because MtaaDAO is not yet deployed, migration can remove legacy shortcuts cleanly in **four sequential phases** without risking live funds or breaking unrelated user/DAO workflows.

### Phase 0: Immediate Quarantine & Feature Kill-Switches (Pre-Alpha / First Push)
**Goal:** Ensure zero unauthenticated, simulated, or shared-key execution endpoints can run accidentally.

1. **Auth & Identity Unification**
   - Files: [server/auth.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/auth.ts), [server/middleware/auth.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/middleware/auth.ts), [server/middleware/rbac.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/middleware/rbac.ts)
   - Change: Standardize `req.user` / `req.principal` across `authenticate` and `authenticateToken` (`id`, `claims.sub`, `roles`, `daos`); fix `rbac.ts:137,200` to read `req.user?.id ?? req.user?.userId ?? req.user?.claims?.sub`.
   - Regression test: Protected routes reject missing/revoked JWTs and invalid CSRF tokens identically regardless of which middleware mounts them.
2. **Router Auth, Public Market Split & 501 Simulation Quarantine**
   - Files: [server/routes.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/routes.ts), [server/index.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/index.ts), [server/routes/v1/yuki/index.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/routes/v1/yuki/index.ts), [dex.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/routes/v1/yuki/dex.ts), [execute.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/routes/v1/yuki/execute.ts), [alerts.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/routes/v1/yuki/alerts.ts), [bridge.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/routes/v1/yuki/bridge.ts), [orders.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/routes/v1/yuki/orders.ts), [strategies.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/routes/v1/yuki/strategies.ts)
   - Change:
     - **Explicitly split public vs. authenticated YUKI surfaces:** Keep genuinely public market-data routes (`market` prices/charts, `discovery` token/protocol metadata, public read-only DEX quotes) accessible without auth behind Redis rate limiting + Zod validation (with safe degraded rate-limit fallback on Redis outage); enforce `authenticate` on **all** personal portfolio/balances, user-specific opportunities, private strategies, DAO analytics, alerts, CEX/DEX/bridge execution, and account/credential routes.
     - **501 Quarantine & Obsolete Route Removal:** Guard simulated endpoints (`/execute/flash-loan`, `/execute/move`, simulated `/staking/*`, simulated `/rebalancing/*`, mock `/portfolio`, no-op `/risk`) to return `501 NOT_IMPLEMENTED` in production/staging (`FEATURE_ALLOW_SIMULATION=true` required for local dev, zero real ledger/hash writes) and remove obsolete/dead simulated routes from production router mounts where practical.
     - **Mount hygiene:** Disable `DELETE /dex/cache` for non-admins; resolve `/exchanges/exchanges/*` double prefix vs unmounted `yuki/exchanges.ts` and the `/api/v1/strategies` shadow mount in `server/index.ts`.
3. **Sever Custodial Key Bypass & Agent Auto-Spend**
   - Files: `server/routes/morio.ts`, `server/services/kwetuService.ts`, `server/services/pendingActionService.ts`, `server/core/kwetu/index.ts`, `server/core/kwetu/execution_bridge.ts`
   - Change: Disable `pendingActionService` direct execution; require `kwetuService.safeExecuteAction` to verify an explicit `agent_proposals` approval (`APPROVED` by eligible user/DAO role or DAO multisig) rather than bare `daoMemberships` membership; remove direct `EXECUTION_REQUEST` bus auto-execution in `KwetuCore`.

### Phase 1: Build the Execution Authority Core (`ExecutionPolicyService` + `financial_operations` Bridge)
**Goal:** Introduce the single policy and lifecycle layer without breaking existing non-custodial wallet and DAO treasury flows.

1. **Create `server/services/execution/executionPolicyService.ts` & `executionIntent.ts`**
   - Implement `ExecutionIntent` Zod validation, explicit `ExecutionMandate` vs. `ExecutionApproval` evaluation, canonical `intentDigest`, fail-closed oracle freshness checks (`priceOracle`), token/chain registry checks (`tokenRegistry.ts`, `chainRegistry.ts`), recipient lock rules, and DAO limits (`treasuryValidationService.evaluateTransferLimits` + `treasuryWhitelist`).
   - Integrate `SharedIdempotencyManager` (`startProcessing` / `recordResult`) and `FinancialOperationService` (`create` → `transition` via `financialOperationState.ts`).
2. **Enforce Redis Distributed Locks & Fail-Closed Production Behavior**
   - Update `rateLimiter.ts` and execution lock helpers so financial write paths fail closed (`503`) if Redis is unavailable in production; move `yuki/algo.ts` off in-memory rate limits.
3. **Unify CEX Credential Storage & Idempotency**
   - Deprecate `CEXCredentialManager` (`libsodium` / `ENCRYPTION_KEY`); standardize exclusively on `CEXCredentialRepository` (`AES-256-GCM` / `MASTER_ENCRYPTION_KEY` + AAD binding) and add `environment` + verified `permissions` (`canWithdraw = false`) enforcement.
   - Fix `OrderIdempotencyRepository` (`order_idempotency_keys`) to use atomic `INSERT ... ON CONFLICT` + remove `Date.now()` fallback.

### Phase 2: Migrate Execution Surfaces Onto the Unified Authority Layer
**Goal:** Route every DEX, CEX, Bridge, Strategy, and Agent action through `ExecutionPolicyService` + `financial_operations`.

1. **DEX & Treasury Swaps (`dex.ts`, `execute.ts`, `rebalancing.ts`, `smartRouter.ts`, `gatewayAggregator.ts`, `treasuryDexRouting.ts`)**
   - **Personal DEX swaps:** Convert `POST /swap` and `POST /swap/batch` from server-signed `STRATEGY_EXECUTOR_PRIVATE_KEY` execution to **non-custodial `prepare` → client wallet sign → `/confirm` on-chain receipt verification**, enforcing `recipientAddress === verifiedUserWallet` and `x-wallet-session` PIN verification.
   - **DAO Treasury swaps & rebalances:** Wrap inside `ChamaTreasury` / vault governance flow (`proposals` → `proposalExecutionQueue` → `treasurySignerService.prepare` → multisig `confirmProposal` + timelock → `executeProposal` → `treasuryWithdrawalService` receipt reconciliation). Remove `STRATEGY_EXECUTOR_PRIVATE_KEY` from `gatewayAggregator` and `treasuryDexRouting`.
2. **CEX Trading & Conditional Orders (`routing.ts`, `orders.ts`, `routes/exchanges.ts`, `cexOrderExecutor.ts`, `cexOrderManager.ts`)**
   - Remove all fallback calls to global platform CCXT keys (`BINANCE_API_KEY` etc.) in user/YUKI routes; require `credentialId` owned by `principal.userId` with `environment` match and 2FA/PIN.
   - Remove `withRetry(2)` blind order retries in `routing.ts`; pass `clientOrderId = financialOperationId` to CCXT.
   - Replace in-memory `CEXOrderExecutor.activeOrders` with persisted DB conditional orders evaluated by a single BullMQ/worker loop acquiring Redis credential locks, updating fills accurately, and calling `ccxt.cancelOrder` on `DELETE`.
   - Fix `realizedPnl = closeResult.average` bug and `users.advanced_mode_enabled` schema mismatch (`yuki/exchanges.ts`) before consolidating routes under one canonical `/api/v1/exchanges` / `/api/v1/yuki/orders` surface.
3. **Bridge & Cross-Chain (`bridge.ts`, `bridgeIntegration.ts`, `crossChainSwapService.ts`, `laterZeroRouterBridge.ts`)**
   - Remove client-trusted `quote` JSON in `bridge.ts`; re-derive and sign/hash quotes server-side with expiry.
   - Enforce ownership checks on `GET /transfer/:id`, `GET /swap/:swapId`, and `POST /transfer/:id/retry`, plus recipient allowlist matching user's registered wallet or DAO destination address.
   - Separate user-signed source-chain lock/burn (`prepare` → client-sign → verify) from platform relayer proof submission (`BRIDGE_PRIVATE_KEY` strictly scoped to verified relayer endpoints, never user destination arbitrary swaps via `SWAP_PRIVATE_KEY`).
4. **Strategies, Bots & Algo Jobs (`yuki/strategies.ts`, `v1/strategies/*`, `algo.ts`, `botExecutionEngine.ts`)**
   - Fix `strategies.ts` schema drift (`user_id` → `creator_id`), unify `POST /:id/deploy` and `POST /deploy` so both enforce 2FA, KYC, and tier quotas.
   - Wire `yuki_algo_jobs` to a real BullMQ worker enforcing chunk caps, kill switch checks per slice, and per-slice `financialOperationId` + `ExecutionPolicyService` checks; enforce user/DAO strategy mandate caps on `botExecutionEngine.ts`.
5. **Agents (`NURU`, `MORIO`, `KWETU`)**
   - Bind NURU strictly to read-only analysis + `agentProposalService.createProposal`.
   - Bind MORIO to producing unsigned `ExecutionIntent` / `agent_proposals` previews (`awaiting_authorization`) rendered for explicit human signature/2FA or DAO multisig flow.
   - Restrict KWETU to executing only `authorized` `ExecutionIntent`s (and for DAO treasury operations, strictly through `treasurySignerService.prepare` + multisig verification—never unilateral EOA spend).

### Phase 3: Continuous Reconciliation, Alerts, & CI Release Gates
**Goal:** Close the loop on accounting truth and enforce security invariants in CI.

1. **Reconciliation Workers:** Extend [treasuryReconciliationJob.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/services/treasuryReconciliationJob.ts) with `yukiReconciliationWorker` reconciling stuck `reconciliation_required` `financial_operations` against CEX `fetchOrder`/`fetchBalance` and EVM receipts, automatically opening `financial_reconciliation_findings` on balance or settlement drift.
2. **Database-Backed Alerts & Watchlists:** Migrate in-memory `ALERTS` (`yuki/alerts.ts`) to PostgreSQL tables scoped by `userId`/`daoId`, verifying ownership on every `GET`/`PATCH`/`DELETE`.
3. **Pre-Deployment CI Gates (Mandatory Before Real Credentials Are Enabled):**
   - Resolve the 13 baseline `npm run typecheck:root` errors cleanly so CI typecheck is green (`0` errors).
---

## Implementation Status (Phases 0–3 Completed)

| Phase | Implemented Components | Verification |
| :--- | :--- | :--- |
| **Phase 0: Quarantine & Auth Normalization** | `buildNormalizedAuthUser` & `getAuthenticatedUserId` in [server/auth.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/auth.ts), [server/middleware/auth.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/middleware/auth.ts), [server/middleware/rbac.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/middleware/rbac.ts); `501` quarantine guard in [simulationQuarantine.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/middleware/simulationQuarantine.ts) applied to simulated YUKI routes; custodial DEX swap quarantine in [dex.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/routes/v1/yuki/dex.ts) & [execute.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/routes/v1/yuki/execute.ts); `crossChainTransfers` ownership checks in [bridge.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/routes/v1/yuki/bridge.ts); autonomous agent execution severed in [kwetuService.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/services/kwetuService.ts) & [server/core/kwetu/index.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/core/kwetu/index.ts) | [yuki-phase0-security.test.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/__tests__/yuki-phase0-security.test.ts) |
| **Phase 1: Execution Authority Core** | [executionIntent.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/services/execution/executionIntent.ts) (`ExecutionIntent` + `computeIntentDigest`); [executionPolicyService.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/services/execution/executionPolicyService.ts) (`ExecutionMandate` vs. `ExecutionApproval`, recipient locks, fail-closed oracle & registry checks); [executionLockService.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/services/execution/executionLockService.ts) (fail-closed Redis locks); Redis rate limiting & bounded `chunks` in [algo.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/routes/v1/yuki/algo.ts); scoped caches & AES-256-GCM preference in [cexCredentialManager.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/services/cexCredentialManager.ts); atomic deterministic keys in [orderIdempotencyRepository.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/repositories/orderIdempotencyRepository.ts) | [execution-policy-phase1.test.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/__tests__/execution-policy-phase1.test.ts) |
| **Phase 2: Execution Surface Migration** | [policyContextResolvers.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/services/execution/policyContextResolvers.ts); per-credential CEX execution & `financial_operations` lifecycle in [routing.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/routes/v1/yuki/routing.ts) & [orders.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/routes/v1/yuki/orders.ts); non-custodial `POST /swap/prepare` + `/swap/confirm` in [dex.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/routes/v1/yuki/dex.ts); server-side quote recomputation in [bridge.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/routes/v1/yuki/bridge.ts); unified `enforceLiveTradingGuards` in [strategies.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/routes/v1/yuki/strategies.ts) | [yuki-phase2-execution.test.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/__tests__/yuki-phase2-execution.test.ts) |
| **Phase 3: Reconciliation, DB Alerts & Typecheck** | [yukiReconciliationWorker.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/services/execution/yukiReconciliationWorker.ts); PostgreSQL `yuki_alerts` table in [alerts.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/routes/v1/yuki/alerts.ts); resolved 13 baseline `npm run typecheck:root` errors across `features.ts`, `rotation.ts`, `investment-pools.ts`, `serviceAccountManager.ts`, `transactionMonitor.ts`, and `useCeloBalance.ts` | [yuki-phase3-reconciliation.test.ts](file:///c:/Users/kagua/repos/mtaa-dao/server/__tests__/yuki-phase3-reconciliation.test.ts) |

> [!NOTE]
> **Remaining Pre-Mainnet Work:** Production deployment still requires live PostgreSQL + Redis integration tests, migrating `yuki/exchanges.ts` / `cex_credentials` legacy rows, deploying audited `ROUTER_DEPLOYMENTS` / `MTAA_ADDRESS` contracts, and replacing `.env` operational keys with HSM/KMS-backed signers.
