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
import { logger } from '../../../utils/logger';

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
  private discoveredServices: Map<string, ServiceInstance> = new Map();
  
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
  async start(): Promise<void> {
    if (this.isRunning) {
      console.warn('[SystemDiscovery] Already running, skipping start');
      return;
    }

    this.isRunning = true;
    console.log('[SystemDiscovery] Starting system discovery and monitoring...');

    try {
      // Initial full discovery
      await this.discoverAll();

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

      console.log(`[SystemDiscovery] Initialized with ${this.discoveredServices.size} services`);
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

    this.discoveredServices.clear();
    discovered.forEach((service) => {
      this.discoveredServices.set(service.id, service);
    });

    this.registry.services = this.discoveredServices;
    this.registry.lastUpdated = new Date();
    this.metrics.lastDiscoveryTime = Date.now() - startTime;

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
    responseTime: number
  ): void {
    const previousStatus = service.healthStatus;
    service.healthStatus = status;
    service.lastHealthCheck = new Date();
    service.lastModifiedAt = new Date();
    service.responseTimes ??= [];
    service.responseTimes.push(responseTime);
    if (service.responseTimes.length > 10) service.responseTimes.shift();
    if (status === ServiceHealthStatus.HEALTHY && service.metadata) {
      const metadata = { ...service.metadata };
      delete metadata.healthCheckError;
      service.metadata = metadata;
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
