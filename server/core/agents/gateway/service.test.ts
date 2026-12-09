import { describe, expect, it, vi } from "vitest";
import { GatewayAgentService } from "./service";
import { MessageBusAdapter } from "./message-bus";

describe("GatewayAgentService response correlation", () => {
  it("uses one update subscription and receives replies published during the request", async () => {
    vi.useFakeTimers();
    const messageBus = new MessageBusAdapter();
    const service = new GatewayAgentService() as any;
    service.messageBus = messageBus;
    service.isInitialized = true;
    service.gatewayAgent = {
      handleMessage: vi.fn(async (request) => ({
        type: "gateway:price_update",
        from: "test",
        timestamp: new Date(),
        payload: {
          requestId: request.payload.requestId,
          data: [{ symbol: "BTC", price: 42 }],
        },
      })),
    };
    service.setupMessageHandlers();
    service.setupMessageHandlers();

    try {
      const request = service.requestPrices(["BTC"]);
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(2000);
      const response = await request;

      expect(response?.payload?.data).toEqual([{ symbol: "BTC", price: 42 }]);
      expect(
        messageBus.getStats().activeSubscriptions.find(
          (subscription) => subscription.type === "gateway:price_update"
        )?.handlerCount
      ).toBe(1);
    } finally {
      service.unsubscribeMessageHandlers.forEach((unsubscribe: () => void) => unsubscribe());
      messageBus.clearSubscriptions();
      vi.useRealTimers();
    }
  });

  it("settles in-flight requests and preserves other subscribers on shutdown", async () => {
    vi.useFakeTimers();
    const messageBus = new MessageBusAdapter();
    const service = new GatewayAgentService() as any;
    const unrelatedHandler = vi.fn(async () => undefined);
    service.messageBus = messageBus;
    service.isInitialized = true;
    service.gatewayAgent = {
      handleMessage: vi.fn(async () => null),
      shutdown: vi.fn(async () => undefined),
    };
    service.setupMessageHandlers();
    const unsubscribeUnrelated = messageBus.subscribe("gateway:price_update", unrelatedHandler);

    try {
      const request = service.requestPrices(["BTC"]);
      await vi.advanceTimersByTimeAsync(0);
      await service.shutdown();

      await expect(request).resolves.toBeNull();
      expect(vi.getTimerCount()).toBe(0);
      expect(service.gatewayAgent).toBeNull();
      expect(messageBus.getStats().activeSubscriptions).toEqual([
        { type: "gateway:price_update", handlerCount: 1 },
      ]);
    } finally {
      unsubscribeUnrelated();
      messageBus.clearSubscriptions();
      vi.useRealTimers();
    }
  });

  it("does not fail while logging malformed request payloads", async () => {
    const messageBus = new MessageBusAdapter();
    const service = new GatewayAgentService() as any;
    service.messageBus = messageBus;
    service.gatewayAgent = { handleMessage: vi.fn(async () => null) };
    service.setupMessageHandlers();

    try {
      await messageBus.publish({
        type: "gateway:price_request",
        from: "test",
        timestamp: new Date(),
        payload: { symbols: "BTC" },
      });
      await messageBus.publish({
        type: "gateway:apy_request",
        from: "test",
        timestamp: new Date(),
        payload: { protocols: "protocol" },
      });

      expect(messageBus.getStats().messagesFailed).toBe(0);
    } finally {
      service.unsubscribeMessageHandlers.forEach((unsubscribe: () => void) => unsubscribe());
      messageBus.clearSubscriptions();
    }
  });
});
