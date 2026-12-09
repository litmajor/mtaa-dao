/**
 * Gateway Agent Service
 * Orchestrates initialization, message handling, and lifecycle management
 * Bridges Gateway Agent with Message Bus and optional Coordinator
 */

import { GatewayAgent, getGatewayAgent, setGatewayAgent } from "./index";
import { logger } from '../../../utils/logger';
import { singletonRegistry } from '../../../utils/singletonRegistry';
import {
  MessageBusAdapter,
  type CoordinatorBridge,
  getMessageBus,
  getCoordinatorBridge,
} from "./message-bus";
import type { GatewayConfig, GatewayMessage, GatewayMessageType } from "./types";
import { type BaseAdapter } from "./adapters/base-adapter";

/**
 * Gateway Agent Service - Main entry point for gateway functionality
 */
export class GatewayAgentService {
  private name = "GATEWAY-AGENT-SERVICE";
  private gatewayAgent: GatewayAgent | null = null;
  private messageBus: MessageBusAdapter;
  private coordinatorBridge: CoordinatorBridge;
  private adapters: Map<string, BaseAdapter> = new Map();
  private unsubscribeMessageHandlers: Array<() => void> = [];
  private pendingResponses = new Map<string, {
    expectedType: GatewayMessageType;
    resolve: (message: GatewayMessage | null) => void;
    timeout: NodeJS.Timeout;
  }>();
  private isInitialized = false;

  constructor() {
    this.messageBus = getMessageBus();
    this.coordinatorBridge = getCoordinatorBridge();
  }

  /**
   * Initialize Gateway Agent Service
   */
  async initialize(
    config: GatewayConfig,
    adapters: Map<string, BaseAdapter>,
    coordinatorInstance?: any
  ): Promise<void> {
    logger.info(`[${this.name}] Initializing...`);

    try {
      if (this.isInitialized) {
        await this.shutdown();
      }

      // Store adapters
      this.adapters = adapters;

      // Create Gateway Agent
      const agent = new GatewayAgent(config);
      setGatewayAgent(agent);
      this.gatewayAgent = agent;

      // Initialize Gateway Agent with adapters
      await this.gatewayAgent.initialize(adapters);

      // Setup message bus handlers
      this.setupMessageHandlers();

      // Register with Coordinator if available
      if (coordinatorInstance) {
        this.coordinatorBridge = getCoordinatorBridge(coordinatorInstance);
        this.coordinatorBridge.registerWithCoordinator(this.gatewayAgent);
      }

      this.isInitialized = true;
      logger.info(`[${this.name}] Initialization complete`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : JSON.stringify(error || {});
      const stack = error instanceof Error ? error.stack : undefined;
      logger.error(`[${this.name}] Initialization failed: ${msg}`, { stack });
      throw error;
    }
  }

  /**
   * Setup message bus handlers for all request types
   */
  private setupMessageHandlers(): void {
    if (!this.gatewayAgent) {
      throw new Error("Gateway Agent not initialized");
    }

    const agent = this.gatewayAgent;

    // Register each handler once per service lifecycle to avoid duplicate subscriptions.
    const handlers = new Map<string, (message: GatewayMessage) => Promise<void>>();

    // Subscribe to price requests
    handlers.set("gateway:price_request", async (message) => {
      const symbols = Array.isArray(message.payload?.symbols)
        ? message.payload.symbols.slice(0, 3).join(",")
        : "";
      logger.debug(`[${this.name}] Processing price request: ${symbols}`);

      const response = await agent.handleMessage(message);
      if (response) {
        await this.messageBus.publish(response);
      }
    });

    // Subscribe to liquidity requests
    handlers.set("gateway:liquidity_request", async (message) => {
      logger.debug(`[${this.name}] Processing liquidity request`);

      const response = await agent.handleMessage(message);
      if (response) {
        await this.messageBus.publish(response);
      }
    });

    // Subscribe to APY requests
    handlers.set("gateway:apy_request", async (message) => {
      const protocols = Array.isArray(message.payload?.protocols)
        ? message.payload.protocols.join(",")
        : "";
      logger.debug(`[${this.name}] Processing APY request for protocols: ${protocols}`);

      const response = await agent.handleMessage(message);
      if (response) {
        await this.messageBus.publish(response);
      }
    });

    // Subscribe to risk requests
    handlers.set("gateway:risk_request", async (message) => {
      const protocols = Array.isArray(message.payload?.protocols)
        ? message.payload.protocols.join(",")
        : "";
      logger.debug(`[${this.name}] Processing risk request for protocols: ${protocols}`);

      const response = await agent.handleMessage(message);
      if (response) {
        await this.messageBus.publish(response);
      }
    });

    // Subscribe to cache invalidation
    handlers.set("gateway:cache_invalidate", async (message) => {
      logger.debug(`[${this.name}] Processing cache invalidation`);

      const response = await agent.handleMessage(message);
      if (response) {
        await this.messageBus.publish(response);
      }
    });

    // Subscribe to status requests
    handlers.set("gateway:status", async (message) => {
      logger.debug(`[${this.name}] Processing status request`);

      const response = await agent.handleMessage(message);
      if (response) {
        await this.messageBus.publish(response);
      }
    });

    this.unsubscribeMessageHandlers.forEach((unsubscribe) => unsubscribe());
    this.unsubscribeMessageHandlers = Array.from(handlers.entries()).map(([messageType, handler]) =>
      this.messageBus.subscribe(messageType as GatewayMessageType, handler)
    );
    for (const messageType of [
      "gateway:price_update",
      "gateway:liquidity_update",
      "gateway:apy_update",
      "gateway:risk_update",
    ] as GatewayMessageType[]) {
      this.unsubscribeMessageHandlers.push(
        this.messageBus.subscribe(messageType, async (message) => {
          const requestId = message.payload?.requestId;
          if (!requestId) return;
          const pending = this.pendingResponses.get(requestId);
          if (!pending || pending.expectedType !== message.type) return;
          clearTimeout(pending.timeout);
          this.pendingResponses.delete(requestId);
          pending.resolve(message);
        })
      );
    }

    logger.info(`[${this.name}] Message handlers registered`);
  }

  /**
   * Request prices through message bus
   */
  async requestPrices(
    symbols: string[],
    chains?: string[],
    preferredSource?: string
  ): Promise<GatewayMessage | null> {
    if (!this.isInitialized) {
      throw new Error("Service not initialized");
    }

    const request = MessageBusAdapter.createRequest("price", {
      symbols,
      chains,
      preferredSource,
    });

    return this.publishAndWaitForResponse(request, "gateway:price_update");
  }

  /**
   * Request liquidity data through message bus
   */
  async requestLiquidity(
    pools?: string[],
    protocols?: string[],
    chain?: string
  ): Promise<GatewayMessage | null> {
    if (!this.isInitialized) {
      throw new Error("Service not initialized");
    }

    const request = MessageBusAdapter.createRequest("liquidity", {
      pools,
      protocols,
      chain,
    });

    return this.publishAndWaitForResponse(request, "gateway:liquidity_update");
  }

  /**
   * Request APY data through message bus
   */
  async requestAPY(
    protocols: string[],
    assets?: string[],
    chain?: string
  ): Promise<GatewayMessage | null> {
    if (!this.isInitialized) {
      throw new Error("Service not initialized");
    }

    const request = MessageBusAdapter.createRequest("apy", {
      protocols,
      assets,
      chain,
    });

    return this.publishAndWaitForResponse(request, "gateway:apy_update");
  }

  /**
   * Request risk data through message bus
   */
  async requestRisk(protocols: string[]): Promise<GatewayMessage | null> {
    if (!this.isInitialized) {
      throw new Error("Service not initialized");
    }

    const request = MessageBusAdapter.createRequest("risk", {
      protocols,
    });

    return this.publishAndWaitForResponse(request, "gateway:risk_update");
  }

  /**
   * Ask the gateway agent to evaluate whether an execution is safe
   * Returns the agent response (may include `isSafeToExecute` in payload.data)
   */
  async requestExecutionCheck(
    payload: { vaultId?: string; tokenSymbol?: string; amount?: number | string; chain?: string; tolerancePct?: number }
  ): Promise<GatewayMessage | null> {
    if (!this.isInitialized) {
      throw new Error('Service not initialized');
    }

    // If the gateway agent instance is available, call handleMessage directly to get synchronous response
    if (this.gatewayAgent && typeof this.gatewayAgent.handleMessage === 'function') {
      const message = {
        type: 'gateway:execution_check',
        from: this.name,
        timestamp: new Date(),
        payload,
      } as GatewayMessage;

      const response = await this.gatewayAgent.handleMessage(message);
      return response;
    }

    // Fallback: publish through message bus and return the request
    const request = MessageBusAdapter.createRequest('risk', { protocols: [] });
    await this.messageBus.publish(request);
    return request;
  }

  private async publishAndWaitForResponse(
    request: GatewayMessage,
    expectedType: GatewayMessageType,
    timeoutMs = 2000
  ): Promise<GatewayMessage | null> {
    const requestId = request.payload?.requestId;
    if (!requestId) {
      throw new Error(`Gateway request ${request.type} is missing a request ID`);
    }
    return new Promise<GatewayMessage | null>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pendingResponses.delete(requestId);
        resolve(null);
      }, timeoutMs);
      this.pendingResponses.set(requestId, { expectedType, resolve, timeout });

      this.messageBus.publish(request).catch((error) => {
        const pending = this.pendingResponses.get(requestId);
        if (!pending) return;
        clearTimeout(pending.timeout);
        this.pendingResponses.delete(requestId);
        reject(error);
      });
    });
  }

  private resolvePendingResponses(): void {
    for (const pending of this.pendingResponses.values()) {
      clearTimeout(pending.timeout);
      pending.resolve(null);
    }
    this.pendingResponses.clear();
  }

  /**
   * Get Gateway Agent status
   */
  async getStatus() {
    if (!this.gatewayAgent) {
      throw new Error("Gateway Agent not initialized");
    }

    return {
      service: {
        initialized: this.isInitialized,
        adaptersCount: this.adapters.size,
        messageBusStats: this.messageBus.getStats(),
      },
      gateway: await this.gatewayAgent.getStatus(),
      coordinator: this.coordinatorBridge.getStats(),
    };
  }

  getAdapterNames(): string[] {
    return Array.from(this.adapters.keys());
  }

  /**
   * Shutdown service gracefully
   */
  async shutdown(): Promise<void> {
    logger.info(`[${this.name}] Shutting down...`);
    this.resolvePendingResponses();
    this.unsubscribeMessageHandlers.forEach((unsubscribe) => unsubscribe());
    this.unsubscribeMessageHandlers = [];
    this.coordinatorBridge.unregisterFromCoordinator();

    try {
      if (this.gatewayAgent) {
        await this.gatewayAgent.shutdown();
      }

      logger.info(`[${this.name}] Shutdown complete`);
    } catch (error) {
      logger.error(`[${this.name}] Shutdown error`, {
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    } finally {
      this.gatewayAgent = null;
      this.adapters = new Map();
      this.isInitialized = false;
    }
  }

  /**
   * Health check
   */
  isHealthy(): boolean {
    return this.isInitialized && this.gatewayAgent !== null;
  }
}

/**
 * Singleton service instance
 */
export function getGatewayAgentService(): GatewayAgentService {
  return singletonRegistry.get('GatewayAgentService', () => new GatewayAgentService());
}

export function setGatewayAgentService(service: GatewayAgentService): void {
  singletonRegistry.register('GatewayAgentService', service);
}

export function resetGatewayAgentService(): void {
  singletonRegistry.delete('GatewayAgentService');
}
