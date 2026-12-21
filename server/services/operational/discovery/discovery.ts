/**
 * System Discovery Module
 * Real-time service detection and health monitoring
 * Continuously maintains current service inventory with health status
 */

import { EventEmitter } from 'events';
import axios from 'axios';
import { createHash } from 'crypto';
import {
  ServiceHealthStatus,
  ServiceType,
  PrivilegeLevel,
  TrustLevel,
  ServiceDiscoveryError,
} from '../types';
import type { ServiceInstance,ServiceRegistry,OperationalFrameworkConfig} from '../types';
import type { MappedRoute } from '../../../middleware/dynamic-route-mapper';
import { logger } from '../../../utils/logger';

const DASHBOARD_PERSONAS = new Set(['okedi', 'yuki', 'amara']);
const AMARA_DASHBOARD_DOMAINS = new Set([
  'portfolio',
  'positions',
  'exposures',
  'risks',
  'yields',
  'summary',
  'vaults-pools',
  'forecast',
]);

export function createServiceId(
  service: Pick<ServiceInstance, 'name' | 'type' | 'host' | 'port'>
): string {
  const identity = [
    service.name.trim().toLowerCase(),
    service.type,
    service.host.trim().toLowerCase(),
    service.port,
  ].join('|');

  return `svc_${createHash('sha256').update(identity).digest('hex').substring(0, 12)}`;
}

export class SystemDiscovery extends EventEmitter {
  private registry: ServiceRegistry;
  private discoveryInterval: NodeJS.Timeout | null = null;
  private healthCheckInterval: NodeJS.Timeout | null = null;
  private config: OperationalFrameworkConfig;
  private isRunning: boolean = false;
  private initialDiscoveryComplete = false;
  private discoveredServices: Map<string, ServiceInstance> = new Map();
  private applicationRoutesByService = new Map<string, MappedRoute[]>();
  
  // Metrics for diagnostics
  private metrics = {
    totalDiscoveries: 0,
    lastDiscoveryTime: 0,
    failedHealthChecks: 0,
    successfulHealthChecks: 0,
  };

  constructor(config: OperationalFrameworkConfig) {
    super();
    this.config = config;
    this.registry = {
      services: new Map(),
      lastUpdated: new Date(),
      sourceAgent: 'SystemDiscovery',
    };
  }

  /**
   * Start the discovery and health monitoring process
   * Runs discovery once on startup, then schedules periodic health checks
   */
  async start(options: { waitForInitialDiscovery?: boolean } = {}): Promise<void> {
    if (this.isRunning) {
      console.warn('[SystemDiscovery] Already running, skipping start');
      return;
    }

    this.isRunning = true;
    console.log('[SystemDiscovery] Starting system discovery and monitoring...');

    try {
      const initialDiscovery = this.discoverAll();
      if (options.waitForInitialDiscovery === false) {
        void initialDiscovery
          .then(() => {
            this.emit('discovery:completed', {
              timestamp: new Date(),
              servicesDiscovered: this.discoveredServices.size,
            });
          })
          .catch((error) => {
            const err = new ServiceDiscoveryError(
              `Initial discovery failed: ${error instanceof Error ? error.message : String(error)}`,
              { originalError: error }
            );
            this.emit('discovery:error', err);
            logger.error('Initial system discovery failed', err);
          });
      } else {
        await initialDiscovery;
      }

      // Schedule continuous health checks
      this.healthCheckInterval = setInterval(
        () => this.performHealthChecks(),
        this.config.discovery.intervalMs
      );

      // Emit started event
      this.emit('discovery:started', {
        timestamp: new Date(),
        servicesDiscovered: this.discoveredServices.size,
      });

      if (options.waitForInitialDiscovery === false) {
        console.log('[SystemDiscovery] Monitoring initialized; initial discovery is running in the background');
      } else {
        console.log(`[SystemDiscovery] Initialized with ${this.discoveredServices.size} services`);
      }
    } catch (error) {
      this.isRunning = false;
      const err = new ServiceDiscoveryError(
        `Failed to start discovery: ${error instanceof Error ? error.message : String(error)}`,
        { originalError: error }
      );
      this.emit('discovery:error', err);
      throw err;
    }
  }

  /**
   * Stop all discovery and monitoring processes
   */
  async stop(): Promise<void> {
    if (!this.isRunning) {
      return;
    }

    this.isRunning = false;

    if (this.discoveryInterval) {
      clearInterval(this.discoveryInterval);
      this.discoveryInterval = null;
    }

    if (this.healthCheckInterval) {
      clearInterval(this.healthCheckInterval);
      this.healthCheckInterval = null;
    }

    console.log('[SystemDiscovery] Stopped');
    this.emit('discovery:stopped', new Date());
  }

  /**
   * Discover all expected services based on configuration
   * Attempts to connect to each service and captures metadata
   */
  private async discoverAll(): Promise<void> {
    console.log('[SystemDiscovery] Running full service discovery...');
    const startTime = Date.now();
    this.metrics.totalDiscoveries++;

    const discoveryPromises = this.config.discovery.expectedServices.map((serviceConfig) =>
      this.discoverService({
        name: serviceConfig.name,
        type: serviceConfig.type,
        host: serviceConfig.host,
        port: serviceConfig.port,
        protocol: serviceConfig.protocol as 'http' | 'https' | 'tcp' | 'udp' | 'ws' | 'wss',
        trustLevel: TrustLevel.TRUSTED,
        privilegeLevel: this.mapServicePrivilege(serviceConfig.type),
        dependencies: [],
        criticalityLevel: this.mapServiceCriticality(serviceConfig.type),
      }).catch((error) => {
        console.error(
          `[SystemDiscovery] Failed to discover ${serviceConfig.name}: ${error instanceof Error ? error.message : String(error)}`
        );
        return null;
      })
    );

    const results = await Promise.all(discoveryPromises);
    const discovered = results.filter((s) => s !== null) as ServiceInstance[];

    const applicationServices = [...this.discoveredServices.values()].filter(
      (service) => service.type === ServiceType.APPLICATION_COMPONENT
    );
    this.discoveredServices.clear();
    discovered.forEach((service) => {
      this.discoveredServices.set(service.id, service);
    });
    const apiServer = discovered.find((service) => service.type === ServiceType.API_SERVER);
    applicationServices.forEach((service) => {
      service.dependencies = apiServer ? [apiServer.id] : [];
      this.discoveredServices.set(service.id, service);
    });

    this.registry.services = this.discoveredServices;
    this.registry.lastUpdated = new Date();
    this.metrics.lastDiscoveryTime = Date.now() - startTime;
    this.initialDiscoveryComplete = true;

    console.log(
      `[SystemDiscovery] Discovery complete: ${discovered.length} services in ${this.metrics.lastDiscoveryTime}ms`
    );
  }

  /**
   * Discover a single service by attempting connection and health check
   */
  private async discoverService(partial: Partial<ServiceInstance>): Promise<ServiceInstance> {
    const now = new Date();

    const service: ServiceInstance = {
      name: partial.name || 'unknown',
      type: partial.type || ServiceType.EXTERNAL_API,
      host: partial.host || 'localhost',
      port: partial.port || 0,
      protocol: partial.protocol || 'http',
      trustLevel: partial.trustLevel || TrustLevel.UNTRUSTED,
      privilegeLevel: partial.privilegeLevel || PrivilegeLevel.GUEST,
      healthStatus: ServiceHealthStatus.UNKNOWN,
      canAccess: partial.canAccess || [],
      canBeAccessedBy: partial.canBeAccessedBy || [],
      dependencies: partial.dependencies || [],
      criticalityLevel: partial.criticalityLevel || 'low',
      createdAt: now,
      discoveredAt: now,
      lastModifiedAt: now,
      id: '',
    };
    service.id = createServiceId(service);

    // Attempt health check to determine if service is running
    await this.checkServiceHealth(service);

    this.emit('service:discovered', service);

    return service;
  }

  /**
   * Check health of a single service
   * Updates health status and response time metrics
   */
  async checkServiceHealth(service: ServiceInstance): Promise<void> {
    const startTime = Date.now();

    try {
      if (service.type === ServiceType.APPLICATION_COMPONENT) {
        this.checkApplicationServiceHealth(service);
        return;
      }

      if (service.type === ServiceType.DATABASE) {
        await this.checkDatabaseHealth(service, startTime);
        return;
      }

      if (service.type === ServiceType.CACHE) {
        await this.checkCacheHealth(service, startTime);
        return;
      }

      const healthCheckUrl = service.healthCheckUrl || this.buildHealthCheckUrl(service);

      if (!healthCheckUrl) {
        this.markHealthCheckResult(service, ServiceHealthStatus.UNKNOWN, Date.now() - startTime);
        return;
      }

      const timeout = this.config.discovery.healthCheckTimeout;
      const response = await axios.get(healthCheckUrl, {
        timeout,
        validateStatus: () => true,
        headers: {
          'User-Agent': 'OperationalFramework/1.0',
        },
      });
      const status = response.status === (service.responseExpectation || 200) || response.status === 200
        ? ServiceHealthStatus.HEALTHY
        : ServiceHealthStatus.DEGRADED;
      this.markHealthCheckResult(service, status, Date.now() - startTime);
    } catch (error) {
      const status = axios.isAxiosError(error) && error.code === 'ETIMEDOUT'
        ? ServiceHealthStatus.DEGRADED
        : ServiceHealthStatus.OFFLINE;
      const statusChanged = service.healthStatus !== status;
      service.metadata = {
        ...service.metadata,
        healthCheckError: error instanceof Error ? error.message : String(error),
      };
      this.markHealthCheckResult(service, status, Date.now() - startTime);
      if (statusChanged) {
        const errorDetails = error instanceof Error
          ? {
              name: error.name,
              message: error.message,
              ...(axios.isAxiosError(error) && error.code ? { code: error.code } : {}),
            }
          : { message: String(error) };
        logger.error('Service health check failed', undefined, {
          service: service.name,
          host: service.host,
          port: service.port,
          protocol: service.protocol,
          error: errorDetails,
        });
      }
    }
  }

  private databaseProbe: Promise<void> | null = null;

  private async checkDatabaseHealth(service: ServiceInstance, startTime: number): Promise<void> {
    const timeoutMs = this.config.discovery.healthCheckTimeout;
    let probe = this.databaseProbe;
    if (!probe) {
      probe = import('../../../db')
        .then(({ pool }) => pool.query('SELECT 1'))
        .then(() => undefined)
        .finally(() => {
          this.databaseProbe = null;
        });
      this.databaseProbe = probe;
    }

    let timeout: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        probe,
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new Error(`Database health probe timed out after ${timeoutMs}ms`)), timeoutMs);
        }),
      ]);
      this.markHealthCheckResult(service, ServiceHealthStatus.HEALTHY, Date.now() - startTime);
    } catch (error) {
      const timedOut = error instanceof Error && error.message.includes('timed out');
      const status = timedOut ? ServiceHealthStatus.DEGRADED : ServiceHealthStatus.OFFLINE;
      const statusChanged = service.healthStatus !== status;
      service.metadata = {
        ...service.metadata,
        healthCheckError: error instanceof Error ? error.message : String(error),
      };
      this.markHealthCheckResult(service, status, Date.now() - startTime);
      if (statusChanged) {
        logger.error('Database service health probe failed', error, {
          service: service.name,
          host: service.host,
          port: service.port,
          timeoutMs,
        });
      }
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  private async checkCacheHealth(service: ServiceInstance, startTime: number): Promise<void> {
    try {
      const { redisService } = await import('../../redis');
      const healthy = await redisService.healthCheck();
      const status = redisService.getStatus();
      service.metadata = {
        ...service.metadata,
        connected: status.connected,
        usingFallback: status.usingFallback,
        circuitState: status.circuitState,
        lastErrorAt: status.lastErrorAt,
      };
      this.markHealthCheckResult(
        service,
        healthy ? ServiceHealthStatus.HEALTHY : ServiceHealthStatus.DEGRADED,
        Date.now() - startTime
      );
    } catch (error) {
      const statusChanged = service.healthStatus !== ServiceHealthStatus.OFFLINE;
      service.metadata = {
        ...service.metadata,
        healthCheckError: error instanceof Error ? error.message : String(error),
      };
      this.markHealthCheckResult(service, ServiceHealthStatus.OFFLINE, Date.now() - startTime);
      if (statusChanged) {
        logger.error('Cache service health probe failed', error, {
          service: service.name,
          host: service.host,
          port: service.port,
        });
      }
    }
  }

  private markHealthCheckResult(
    service: ServiceInstance,
    status: ServiceHealthStatus,
    responseTime?: number
  ): void {
    const previousStatus = service.healthStatus;
    service.healthStatus = status;
    service.lastHealthCheck = new Date();
    service.lastModifiedAt = new Date();
    if (responseTime !== undefined && Number.isFinite(responseTime)) {
      service.responseTimes ??= [];
      service.responseTimes.push(responseTime);
      if (service.responseTimes.length > 10) service.responseTimes.shift();
    }
    if (status === ServiceHealthStatus.HEALTHY && service.metadata) {
      const metadata = { ...service.metadata };
      delete metadata.healthCheckError;
      service.metadata = metadata;
    }

    if (previousStatus !== status) {
      this.emit('service:health_changed', {
        service: service.id,
        name: service.name,
        previousStatus,
        status,
        timestamp: new Date(),
      });
    }

    if (status === ServiceHealthStatus.HEALTHY) {
      this.metrics.successfulHealthChecks++;
    } else if (previousStatus !== status) {
      this.metrics.failedHealthChecks++;
      this.emit('service:unhealthy', {
        service: service.name,
        status,
        timestamp: new Date(),
      });
    }
  }

  /**
   * Register in-process API components from the complete Express route inventory.
   */
  registerApplicationRoutes(routes: MappedRoute[]): void {
    const groupedRoutes = new Map<string, { prefix: string; area: string; routes: MappedRoute[] }>();

    for (const route of routes) {
      const segments = route.path.split('?')[0].split('/').filter(Boolean);
      if (segments[0]?.toLowerCase() !== 'api') continue;

      const version = /^v\d+$/i.test(segments[1] || '') ? segments[1] : undefined;
      const areaIndex = version ? 2 : 1;
      const rootArea = (segments[areaIndex] || version || 'core').toLowerCase();
      const nextSegment = segments[areaIndex + 1];
      const child = nextSegment?.toLowerCase();
      let area = rootArea;
      let domainSegmentCount = areaIndex + 1;

      if (rootArea === 'yuki' && child && !child.startsWith(':')) {
        area = `${rootArea}-${child}`;
        domainSegmentCount = areaIndex + 2;
      } else if (rootArea === 'dashboard' && child) {
        if (DASHBOARD_PERSONAS.has(child)) {
          area = `${child}-dashboard`;
          domainSegmentCount = areaIndex + 2;
        } else if (!version && AMARA_DASHBOARD_DOMAINS.has(child)) {
          area = `amara-${child}`;
          domainSegmentCount = areaIndex + 2;
        }
      }

      const prefixSegments = segments.slice(0, Math.min(domainSegmentCount, segments.length));
      const prefix = `/${prefixSegments.join('/')}`;
      const key = `${prefix.toLowerCase()}:${area}`;
      const group = groupedRoutes.get(key) ?? { prefix, area, routes: [] };
      group.routes.push(route);
      groupedRoutes.set(key, group);
    }

    const apiServer = [...this.discoveredServices.values()].find(
      (service) => service.type === ServiceType.API_SERVER
    );
    const registeredIds = new Set<string>();
    let changed = false;

    for (const { prefix, area, routes: groupRoutes } of groupedRoutes.values()) {
      const words = area.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[-_]/g, ' ').split(/\s+/);
      const areaName = words
        .filter(Boolean)
        .map((word) => `${word[0].toUpperCase()}${word.slice(1)}`)
        .join(' ');
      const identity = {
        name: `${areaName} Application Service`,
        type: ServiceType.APPLICATION_COMPONENT,
        host: 'in-process',
        port: 0,
      };
      const id = createServiceId(identity);
      registeredIds.add(id);

      const metadata = {
        source: 'express-route-registry',
        registrationState: 'registered',
        domain: area.replace(/-/g, '/'),
        routePrefix: prefix,
        routeCount: groupRoutes.length,
        protectedRouteCount: groupRoutes.filter((route) => route.protected).length,
        methods: [...new Set(groupRoutes.map((route) => route.method))].sort(),
        routePaths: groupRoutes.map((route) => `${route.method} ${route.path}`).sort(),
      };
      const now = new Date();
      const existing = this.discoveredServices.get(id);

      if (existing) {
        const previousMetadata = existing.metadata ?? {};
        const routeMetadataChanged =
          previousMetadata.routePrefix !== metadata.routePrefix ||
          previousMetadata.routeCount !== metadata.routeCount ||
          previousMetadata.protectedRouteCount !== metadata.protectedRouteCount ||
          JSON.stringify(previousMetadata.methods) !== JSON.stringify(metadata.methods) ||
          JSON.stringify(previousMetadata.routePaths) !== JSON.stringify(metadata.routePaths);
        if (routeMetadataChanged) {
          existing.metadata = { ...previousMetadata, ...metadata };
          existing.dependencies = apiServer ? [apiServer.id] : [];
          existing.lastModifiedAt = now;
          changed = true;
          this.emit('service:updated', { service: existing, timestamp: now });
        }
      } else {
        const service: ServiceInstance = {
          ...identity,
          id,
          protocol: 'http',
          healthStatus: ServiceHealthStatus.UNKNOWN,
          trustLevel: TrustLevel.TRUSTED,
          privilegeLevel: PrivilegeLevel.SERVICE,
          canAccess: [],
          canBeAccessedBy: [],
          dependencies: apiServer ? [apiServer.id] : [],
          criticalityLevel: 'medium',
          createdAt: now,
          discoveredAt: now,
          lastModifiedAt: now,
          metadata,
        };
        this.discoveredServices.set(id, service);
        changed = true;
        this.emit('service:discovered', service);
      }

      this.applicationRoutesByService.set(id, groupRoutes);
    }

    for (const [id] of this.applicationRoutesByService) {
      if (registeredIds.has(id)) continue;
      this.applicationRoutesByService.delete(id);
      const removedService = this.discoveredServices.get(id);
      if (removedService) {
        this.discoveredServices.delete(id);
        changed = true;
        this.emit('service:removed', { service: removedService, timestamp: new Date() });
      }
    }

    if (changed) {
      this.registry.services = this.discoveredServices;
      this.registry.lastUpdated = new Date();
      this.emit('application-services:registered', {
        timestamp: this.registry.lastUpdated,
        serviceCount: registeredIds.size,
      });
    }
  }

  private checkApplicationServiceHealth(service: ServiceInstance): void {
    const routes = this.applicationRoutesByService.get(service.id) ?? [];
    const observedRoutes = routes.filter(
      (route) => route.accessLog.lastAccessed && route.accessLog.lastStatusCode !== undefined
    );
    const latestRoute = observedRoutes.reduce<MappedRoute | undefined>(
      (latest, route) =>
        !latest || route.accessLog.lastAccessed!.getTime() > latest.accessLog.lastAccessed!.getTime()
          ? route
          : latest,
      undefined
    );
    const latestStatus = latestRoute?.accessLog.lastStatusCode;
    const status = latestStatus === undefined
      ? ServiceHealthStatus.UNKNOWN
      : latestStatus >= 500
        ? ServiceHealthStatus.DEGRADED
        : ServiceHealthStatus.HEALTHY;

    service.metadata = {
      ...service.metadata,
      requestCount: routes.reduce((total, route) => total + route.accessLog.totalRequests, 0),
      lastRequestAt: latestRoute?.accessLog.lastAccessed?.toISOString(),
      lastStatusCode: latestStatus,
      lastError: latestStatus !== undefined && latestStatus >= 500
        ? latestRoute?.accessLog.lastError
        : undefined,
    };
    this.markHealthCheckResult(service, status);
  }

  /**
   * Perform health checks on all discovered services
   * Called periodically to maintain current system state
   */
  private async performHealthChecks(): Promise<void> {
    const promises: Promise<void>[] = [];

    for (const service of this.discoveredServices.values()) {
      promises.push(this.checkServiceHealth(service));
    }

    await Promise.allSettled(promises);

    // Update registry timestamp
    this.registry.lastUpdated = new Date();

    this.emit('health:checked', {
      timestamp: new Date(),
      serviceCount: this.discoveredServices.size,
    });
  }

  /**
   * Build a default health check URL based on service type and configuration
   */
  private buildHealthCheckUrl(service: ServiceInstance): string | null {
    if (!service.host || !service.port) {
      return null;
    }

    const baseUrl = `${service.protocol}://${service.host}:${service.port}`;

    switch (service.type) {
      case ServiceType.API_SERVER:
        return `${baseUrl}/health`;
      case ServiceType.DATABASE:
      case ServiceType.CACHE:
        return null;
      case ServiceType.MONITORING:
        return `${baseUrl}/-/healthy`;
      case ServiceType.LOAD_BALANCER:
        return `${baseUrl}/health`;
      case ServiceType.WEBSOCKET_HUB:
        return `${baseUrl}/health`;
      case ServiceType.LLM_SERVICE:
        return `${baseUrl}/health`;
      default:
        return null;
    }
  }

  /**
   * Map service type to default privilege level
   */
  private mapServicePrivilege(type: ServiceType): PrivilegeLevel {
    switch (type) {
      case ServiceType.API_SERVER:
        return PrivilegeLevel.SERVICE;
      case ServiceType.DATABASE:
        return PrivilegeLevel.ROOT;
      case ServiceType.CACHE:
        return PrivilegeLevel.SERVICE;
      case ServiceType.AGENT_SYSTEM:
        return PrivilegeLevel.ADMIN;
      case ServiceType.PAYMENT_GATEWAY:
        return PrivilegeLevel.ADMIN;
      default:
        return PrivilegeLevel.SERVICE;
    }
  }

  /**
   * Map service type to default criticality level
   */
  private mapServiceCriticality(type: ServiceType): 'critical' | 'high' | 'medium' | 'low' {
    switch (type) {
      case ServiceType.API_SERVER:
        return 'critical';
      case ServiceType.DATABASE:
        return 'critical';
      case ServiceType.CACHE:
        return 'high';
      case ServiceType.MONITORING:
        return 'medium';
      case ServiceType.PAYMENT_GATEWAY:
        return 'critical';
      default:
        return 'medium';
    }
  }

  /**
   * Get current service registry snapshot
   */
  getRegistry(): ServiceRegistry {
    return {
      ...this.registry,
      services: new Map(this.discoveredServices), // Return copy
    };
  }

  /**
   * Get all discovered services
   */
  getServices(): ServiceInstance[] {
    return Array.from(this.discoveredServices.values());
  }

  /**
   * Get specific service by ID
   */
  getService(id: string): ServiceInstance | undefined {
    return this.discoveredServices.get(id);
  }

  /**
   * Get services by type
   */
  getServicesByType(type: ServiceType): ServiceInstance[] {
    return Array.from(this.discoveredServices.values()).filter((s) => s.type === type);
  }

  /**
   * Get services by health status
   */
  getServicesByHealth(status: ServiceHealthStatus): ServiceInstance[] {
    return Array.from(this.discoveredServices.values()).filter((s) => s.healthStatus === status);
  }

  /**
   * Get discovery metrics
   */
  getMetrics() {
    return { ...this.metrics };
  }

  /**
   * Check if discovery is currently running
   */
  isDiscoveryRunning(): boolean {
    return this.isRunning;
  }

  hasCompletedInitialDiscovery(): boolean {
    return this.initialDiscoveryComplete;
  }
}

// Export singleton instance
let discoveryInstance: SystemDiscovery | null = null;

export function initializeDiscovery(config: OperationalFrameworkConfig): SystemDiscovery {
  if (!discoveryInstance) {
    discoveryInstance = new SystemDiscovery(config);
  }
  return discoveryInstance;
}

export function getDiscovery(): SystemDiscovery {
  if (!discoveryInstance) {
    throw new Error('SystemDiscovery not initialized. Call initializeDiscovery first.');
  }
  return discoveryInstance;
}
