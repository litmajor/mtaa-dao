/**
 * Operational Framework Orchestrator
 * Main integration point for all operational modules
 * Coordinates discovery, auditing, validation, remediation
 */

import { EventEmitter } from 'events';
import {
  type OperationalFrameworkConfig,
  type OperationalState,
  ServiceType,
  PrivilegeLevel,
  TrustLevel,
  AuditActionType,
} from './types';
import { initializeDiscovery, getDiscovery } from './discovery/discovery';
import { initializeAuditLogger, getAuditLogger } from './audit/logger';
import { initializeVault, getVault } from './vault/manager';
import { SystemMetadataModel, ArchitectureValidator } from './validation/metadata';
import { initializeRemediation, getRemediation } from './remediation/executor';
import type { MappedRoute } from '../../middleware/dynamic-route-mapper';

export class OperationalFramework extends EventEmitter {
  private config: OperationalFrameworkConfig;
  private isInitialized: boolean = false;
  private state: OperationalState | null = null;

  private metadataModel: SystemMetadataModel | null = null;
  private validator: ArchitectureValidator | null = null;
  private validationDebounceTimer: NodeJS.Timeout | null = null;
  private validationChangeListener: (() => void) | null = null;
  private discoveryReadyListener: (() => void) | null = null;
  private discoveryReady = false;
  private validationInProgress = false;
  private validationQueued = false;

  constructor(config: OperationalFrameworkConfig) {
    super();
    this.config = config;
  }

  /**
   * Initialize all operational framework components
   * Must be called once on application startup
   */
  async initialize(): Promise<void> {
    if (this.isInitialized) {
      console.warn('[OperationalFramework] Already initialized');
      return;
    }

    console.log('[OperationalFramework] Initializing operational framework...');

    try {
      // Initialize core components
      if (this.config.discovery.enabled) {
        console.log('[OperationalFramework] Initializing service discovery...');
        initializeDiscovery(this.config);
        const discovery = getDiscovery();
        await discovery.start({ waitForInitialDiscovery: false });
      }

      if (this.config.audit.enabled) {
        console.log('[OperationalFramework] Initializing audit logger...');
        initializeAuditLogger(this.config);
        const auditLogger = getAuditLogger();

        // Log framework startup
        await auditLogger.logEvent(
          AuditActionType.DEPLOYMENT_INITIATED,
          'system',
          undefined,
          'operational_framework',
          undefined,
          { version: '1.0.0' },
          'Operational Framework initialized'
        );
      }

      if (this.config.vault.enabled) {
        console.log('[OperationalFramework] Initializing secure vault...');
        const vault = initializeVault(this.config);
        await vault.initialize();
      }

      if (this.config.remediation.enabled) {
        console.log('[OperationalFramework] Initializing remediation executor...');
        initializeRemediation(this.config);
      }

      // Initialize validation components
      if (this.config.validation.enabled) {
        console.log('[OperationalFramework] Initializing architecture validator...');
        this.metadataModel = new SystemMetadataModel(this.config);
        this.validator = new ArchitectureValidator(this.config, this.metadataModel);

        // Validate after discovery completes and whenever topology or health changes.
        this.scheduleValidation();
      }

      this.isInitialized = true;

      this.emit('framework:initialized', {
        timestamp: new Date(),
        config: {
          discoveryEnabled: this.config.discovery.enabled,
          auditEnabled: this.config.audit.enabled,
          vaultEnabled: this.config.vault.enabled,
          validationEnabled: this.config.validation.enabled,
          remediationEnabled: this.config.remediation.enabled,
        },
      });

      console.log('[OperationalFramework] Framework initialized successfully');
    } catch (error) {
      console.error(
        `[OperationalFramework] Initialization failed: ${error instanceof Error ? error.message : String(error)}`
      );
      throw error;
    }
  }

  /**
   * Shutdown all operational framework components
   * Should be called on application shutdown
   */
  async shutdown(): Promise<void> {
    console.log('[OperationalFramework] Shutting down...');

    this.stopValidationScheduling();

    if (this.config.discovery.enabled) {
      const discovery = getDiscovery();
      await discovery.stop();
    }

    if (this.config.vault.enabled) {
      const vault = getVault();
      await vault.shutdown();
    }

    this.isInitialized = false;

    this.emit('framework:shutdown', new Date());
    console.log('[OperationalFramework] Shutdown complete');
  }

  /**
   * Get current operational state
   * Complete snapshot of system topology, health, and audit trail
   */
  async getOperationalState(): Promise<OperationalState> {
    if (!this.isInitialized) {
      throw new Error('Framework not initialized');
    }

    const now = new Date();
    const discovery = getDiscovery();
    const auditLogger = getAuditLogger();
    const vault = getVault();
    const remediation = getRemediation();
    const metadata = this.metadataModel?.getMetadata();
    if (!metadata) {
      throw new Error('System metadata is not available; enable discovery and validation before requesting operational state.');
    }

    const state: OperationalState = {
      id: `state_${Date.now()}`,
      timestamp: now,
      registry: discovery.getRegistry(),
      metadata,
      dependencyGraph: this.metadataModel?.getDependencyGraph() ?? {
        nodes: new Map(),
        edges: new Map(),
        cycles: [],
        riskZones: [],
      },
      vault: {
        credentials: new Map(),
        rotationSchedule: new Map(),
        driftDetections: vault.getDriftDetections(),
      },
      recentAuditEvents: auditLogger.getEvents().slice(-50),
      recentRemediations: remediation.getActions().slice(-20),
      recentGaps: [],
      overallHealth: 'healthy',
      lastValidationTime: metadata.capturedAt,
      nextValidationTime: null,
      criticalAlerts: [],
      warningAlerts: [],
    };

    // Compute overall health
    const unhealthyServices = discovery.getServices().filter(
      (service) => service.healthStatus === 'degraded' || service.healthStatus === 'offline'
    );
    if (unhealthyServices.length > 0) {
      state.overallHealth = 'degraded';
      state.warningAlerts.push(
        `${unhealthyServices.length} services are not healthy: ${unhealthyServices.map((s) => `${s.name} (${s.healthStatus})`).join(', ')}`
      );
    }

    const vaultStats = vault.getStatistics();
    if (vaultStats.compromisedCredentials > 0) {
      state.overallHealth = 'critical';
      state.criticalAlerts.push(
        `${vaultStats.compromisedCredentials} credentials compromised - immediate action required`
      );
    }

    if (vaultStats.credentialsDueForRotation > 0) {
      state.warningAlerts.push(`${vaultStats.credentialsDueForRotation} credentials due for rotation`);
    }

    return state;
  }

  /**
   * Perform full system validation
   * Runs architecture validation and generates report
   */
  async validate(): Promise<any> {
    if (!this.validator || !this.metadataModel) {
      throw new Error('Validator not initialized');
    }

    // Generate fresh metadata
    await this.metadataModel.generateMetadata();

    // Run validation
    const report = await this.validator.validate();

    // Update gaps in state
    if (this.state) {
      this.state.recentGaps = report.gaps;
    }

    this.emit('validation:complete', {
      timestamp: new Date(),
      report,
    });

    return report;
  }

  /**
   * Debounce validation until discovery or a meaningful service state changes.
   */
  private scheduleValidation(): void {
    const discovery = getDiscovery();
    this.discoveryReady = !this.config.discovery.enabled || discovery.hasCompletedInitialDiscovery();
    this.validationChangeListener = () => {
      if (this.discoveryReady) this.queueValidation();
    };
    this.discoveryReadyListener = () => {
      this.discoveryReady = true;
      this.queueValidation();
    };

    discovery.on('discovery:completed', this.discoveryReadyListener);
    discovery.on('discovery:error', this.discoveryReadyListener);
    for (const event of [
      'service:discovered',
      'service:removed',
      'service:updated',
      'service:health_changed',
      'application-services:registered',
    ]) {
      discovery.on(event, this.validationChangeListener);
    }

    if (this.discoveryReady) this.queueValidation();
  }

  private queueValidation(): void {
    if (this.validationDebounceTimer) clearTimeout(this.validationDebounceTimer);
    this.validationDebounceTimer = setTimeout(() => {
      this.validationDebounceTimer = null;
      if (this.validationInProgress) {
        this.validationQueued = true;
        return;
      }

      this.validationInProgress = true;
      void this.validate()
        .catch((error) => {
          console.error(
            `[OperationalFramework] Validation failed: ${error instanceof Error ? error.message : String(error)}`
          );
        })
        .finally(() => {
          this.validationInProgress = false;
          if (this.validationQueued) {
            this.validationQueued = false;
            this.queueValidation();
          }
        });
    }, 100);
  }

  private stopValidationScheduling(): void {
    if (this.validationChangeListener || this.discoveryReadyListener) {
      const discovery = getDiscovery();
      if (this.validationChangeListener) {
        for (const event of [
          'service:discovered',
          'service:removed',
          'service:updated',
          'service:health_changed',
          'application-services:registered',
        ]) {
          discovery.removeListener(event, this.validationChangeListener);
        }
        this.validationChangeListener = null;
      }
      if (this.discoveryReadyListener) {
        discovery.removeListener('discovery:completed', this.discoveryReadyListener);
        discovery.removeListener('discovery:error', this.discoveryReadyListener);
        this.discoveryReadyListener = null;
      }
    }
    if (this.validationDebounceTimer) {
      clearTimeout(this.validationDebounceTimer);
      this.validationDebounceTimer = null;
    }
    this.validationQueued = false;
  }

  /**
   * Register the application's complete route inventory as operational components.
   */
  registerApplicationRoutes(routes: MappedRoute[]): void {
    getDiscovery().registerApplicationRoutes(routes);
  }

  /**
   * Check if framework is initialized
   */
  isInitialized_(): boolean {
    return this.isInitialized;
  }

  /**
   * Export full operational state for forensics
   */
  async exportState(): Promise<string> {
    const state = await this.getOperationalState();
    const auditLogger = getAuditLogger();

    return JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        operationalState: state,
        auditTrail: auditLogger.getTrail(),
        auditStatistics: auditLogger.getStatistics(),
      },
      null,
      2
    );
  }

  /**
   * Get framework statistics
   */
  getStatistics() {
    const discovery = getDiscovery();
    const auditLogger = getAuditLogger();
    const vault = getVault();
    const remediation = getRemediation();

    return {
      discovery: discovery.getMetrics(),
      audit: auditLogger.getStatistics(),
      vault: vault.getStatistics(),
      remediation: remediation.getStatistics(),
      framework: {
        initialized: this.isInitialized,
        uptime: 'N/A', // Would track from initialization
      },
    };
  }
}

// Export singleton instance
let frameworkInstance: OperationalFramework | null = null;

/**
 * Initialize the operational framework singleton
 * Call this once during application startup
 */
export async function initializeOperationalFramework(
  config: OperationalFrameworkConfig
): Promise<OperationalFramework> {
  if (!frameworkInstance) {
    frameworkInstance = new OperationalFramework(config);
  }

  await frameworkInstance.initialize();
  return frameworkInstance;
}

/**
 * Get the operational framework singleton
 */
export function getOperationalFramework(): OperationalFramework {
  if (!frameworkInstance) {
    throw new Error('OperationalFramework not initialized. Call initializeOperationalFramework first.');
  }

  return frameworkInstance;
}
