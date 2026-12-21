import type { Request, Response, NextFunction } from 'express';
import { performance } from 'perf_hooks';
import { logger } from '../utils/logger';
import { getHeapUsageSummary } from '../utils/memoryUsage';
import { heapSnapshotMonitor } from '../utils/heapSnapshotMonitor';
import { getEventEmitter } from '../middleware/websocket-event-emitter';

// Simple Prometheus-style metrics (without external dependency)
class PrometheusMetrics {
  private readonly maxHistogramSamples = 1000;
  private metrics: Map<string, any> = new Map();
  private counters: Map<string, number> = new Map();
  private gauges: Map<string, number> = new Map();
  private histograms: Map<string, number[]> = new Map();

  counter(name: string, labels?: Record<string, string>): void {
    const key = this.getKey(name, labels);
    this.counters.set(key, (this.counters.get(key) || 0) + 1);
  }

  setCounter(name: string, value: number): void {
    this.counters.set(name, value);
  }

  gauge(name: string, value: number, labels?: Record<string, string>): void {
    const key = this.getKey(name, labels);
    this.gauges.set(key, value);
  }

  histogram(name: string, value: number, labels?: Record<string, string>): void {
    const key = this.getKey(name, labels);
    if (!this.histograms.has(key)) {
      this.histograms.set(key, []);
    }
    const values = this.histograms.get(key)!;
    values.push(value);
    if (values.length > this.maxHistogramSamples) {
      values.splice(0, values.length - this.maxHistogramSamples);
    }
  }

  private getKey(name: string, labels?: Record<string, string>): string {
    if (!labels) return name;
    const labelStr = Object.entries(labels)
      .map(([k, v]) => `${k}="${v}"`)
      .join(',');
    return `${name}{${labelStr}}`;
  }

  getMetrics(): string {
    const lines: string[] = [];

    // Counters
    for (const [key, value] of this.counters.entries()) {
      lines.push(`# TYPE ${key.split('{')[0]} counter`);
      lines.push(`${key} ${value}`);
    }

    // Gauges
    for (const [key, value] of this.gauges.entries()) {
      lines.push(`# TYPE ${key.split('{')[0]} gauge`);
      lines.push(`${key} ${value}`);
    }

    // Histograms
    for (const [key, values] of this.histograms.entries()) {
      const baseName = key.split('{')[0];
      lines.push(`# TYPE ${baseName} histogram`);

      const sorted = [...values].sort((a, b) => a - b);
      const count = values.length;
      const sum = values.reduce((a, b) => a + b, 0);

      lines.push(`${key.replace('}', ',quantile="0.5"}')} ${this.quantile(sorted, 0.5)}`);
      lines.push(`${key.replace('}', ',quantile="0.95"}')} ${this.quantile(sorted, 0.95)}`);
      lines.push(`${key.replace('}', ',quantile="0.99"}')} ${this.quantile(sorted, 0.99)}`);
      lines.push(`${baseName}_count${key.includes('{') ? key.substring(key.indexOf('{')) : ''} ${count}`);
      lines.push(`${baseName}_sum${key.includes('{') ? key.substring(key.indexOf('{')) : ''} ${sum}`);
    }

    return lines.join('\n');
  }

  private quantile(sorted: number[], q: number): number {
    const index = Math.ceil(sorted.length * q) - 1;
    return sorted[Math.max(0, index)] || 0;
  }

  reset(): void {
    this.counters.clear();
    this.gauges.clear();
    this.histograms.clear();
  }
}

const prometheus = new PrometheusMetrics();

export interface SystemMetrics {
  timestamp: number;
  memory: NodeJS.MemoryUsage;
  uptime: number;
  activeConnections: number;
  requestCount: number;
  errorCount: number;
  avgResponseTime: number;
  cpuUsage: number;
}

export interface RequestMetrics {
  method: string;
  route: string;
  statusCode: number;
  responseTime: number;
  timestamp: number;
  userAgent?: string;
  ip?: string;
  userId?: string;
}

export interface DatabaseMetrics {
  activeConnections: number;
  totalQueries: number;
  slowQueries: number;
  avgQueryTime: number;
  errors: number;
}

export interface BusinessMetrics {
  activeUsers: number;
  totalTransactions: number;
  totalVolumeUSD: number;
  totalProposals: number;
  activeVaults: number;
  totalStaked: number;
}

class MetricsCollector {
  private static instance: MetricsCollector;
  private metrics: Record<string, any> = {};
  private requestCount = 0;
  private errorCount = 0;
  private responseTimes: number[] = [];
  private activeConnections = 0;

  private constructor() {
    this.metrics = {
      requests: [],
      system: [],
      database: [],
      business: []
    };

    // Collect system metrics every 30 seconds
    setInterval(() => this.collectSystemMetrics(), 30000);

    // Clean old metrics every hour
    setInterval(() => this.cleanOldMetrics(), 3600000);
  }

  public static getInstance(): MetricsCollector {
    if (!MetricsCollector.instance) {
      MetricsCollector.instance = new MetricsCollector();
    }
    return MetricsCollector.instance;
  }

  public requestMiddleware() {
    return (req: Request, res: Response, next: NextFunction) => {
      const startTime = performance.now();
      this.activeConnections++;

      res.on('finish', () => {
        const endTime = performance.now();
        const responseTime = endTime - startTime;

        this.requestCount++;
        this.responseTimes.push(responseTime);
        if (this.responseTimes.length > 1000) this.responseTimes.shift();

        if (res.statusCode >= 400) {
          this.errorCount++;
        }

        const metric: RequestMetrics = {
          method: req.method,
          route: typeof req.route?.path === 'string'
            ? `${req.baseUrl}${req.route.path}`
            : 'unmatched',
          statusCode: res.statusCode,
          responseTime,
          timestamp: Date.now(),
          userAgent: req.get('User-Agent'),
          ip: req.ip,
          userId: (req as any).user?.id
        };

        this.addRequestMetric(metric);
        this.activeConnections--;
      });

      next();
    };
  }

  private addRequestMetric(metric: RequestMetrics) {
    this.metrics.requests.push(metric);

    // Update Prometheus metrics
    prometheus.counter('http_requests_total', {
      method: metric.method,
      route: metric.route,
      status: metric.statusCode.toString()
    });

    prometheus.histogram('http_request_duration_ms', metric.responseTime, {
      method: metric.method,
      route: metric.route
    });

    if (metric.statusCode >= 400) {
      prometheus.counter('http_request_errors_total', {
        method: metric.method,
        route: metric.route,
        status: metric.statusCode.toString()
      });
    }

    // Log slow requests
    if (metric.responseTime > 1000) {
      logger.warn(`Slow request: ${metric.method} ${metric.route} took ${metric.responseTime}ms`);
    }

    // Log errors
    if (metric.statusCode >= 500) {
      logger.error(`Server error: ${metric.method} ${metric.route} returned ${metric.statusCode}`);
    }
  }

  private collectSystemMetrics() {
    const memoryUsage = process.memoryUsage();
    const heapSummary = getHeapUsageSummary(memoryUsage);
    heapSnapshotMonitor.captureIfNeeded(heapSummary);
    const cpuUsage = process.cpuUsage();

    const metric: SystemMetrics = {
      timestamp: Date.now(),
      memory: memoryUsage,
      uptime: process.uptime(),
      activeConnections: this.activeConnections,
      requestCount: this.requestCount,
      errorCount: this.errorCount,
      avgResponseTime: this.getAverageResponseTime(),
      cpuUsage: cpuUsage.user / 1000000 // Convert to seconds
    };

    this.metrics.system.push(metric);

    // Update Prometheus metrics
    prometheus.gauge('nodejs_memory_usage_bytes', memoryUsage.heapUsed, { type: 'heap_used' });
    prometheus.gauge('nodejs_memory_usage_bytes', memoryUsage.heapTotal, { type: 'heap_total' });
    prometheus.gauge('nodejs_memory_usage_bytes', memoryUsage.external, { type: 'external' });
    prometheus.gauge('process_uptime_seconds', process.uptime());
    prometheus.gauge('http_requests_total', this.requestCount);
    prometheus.gauge('http_request_errors_total', this.errorCount);
    prometheus.gauge('http_request_duration_ms', this.getAverageResponseTime());
    prometheus.gauge('http_active_connections', this.activeConnections);

    // Emit WebSocket metrics update for real-time dashboard
    try {
      const wsEmitter = getEventEmitter();
      wsEmitter.emitMetrics(
        'system',
        {
          memory: {
            heapUsed: `${(memoryUsage.heapUsed / 1024 / 1024).toFixed(2)}MB`,
            heapTotal: `${(memoryUsage.heapTotal / 1024 / 1024).toFixed(2)}MB`,
            external: `${(memoryUsage.external / 1024 / 1024).toFixed(2)}MB`
          },
          uptime: `${(metric.uptime / 60 / 60).toFixed(2)}h`,
          activeConnections: this.activeConnections,
          requestCount: this.requestCount,
          errorCount: this.errorCount,
          avgResponseTime: `${this.getAverageResponseTime().toFixed(2)}ms`,
          cpuUsage: `${(cpuUsage.user / 1000000).toFixed(2)}s`,
          timestamp: metric.timestamp
        },
        'system'  // userId for audit
      );
    } catch (wsError) {
      logger.debug('Failed to emit WebSocket metrics event', { wsError: String(wsError) });
    }

    // Log memory warnings
    if (heapSummary.usagePercent > 85) {
      logger.error('Critical heap pressure', {
        heapUsedMB: heapSummary.usedMB,
        heapLimitMB: heapSummary.limitMB,
        heapUsagePercent: heapSummary.usagePercent,
      });
    } else if (heapSummary.usagePercent > 70) {
      logger.warn('High heap pressure', {
        heapUsedMB: heapSummary.usedMB,
        heapLimitMB: heapSummary.limitMB,
        heapUsagePercent: heapSummary.usagePercent,
      });
    }
  }

  public addDatabaseMetric(metric: DatabaseMetrics) {
    this.metrics.database.push({
      ...metric,
      timestamp: Date.now()
    } as any);
  }

  /**
   * Report DB pool gauges for Prometheus-style metrics
   */
  public reportDbPoolMetrics(total: number, idle: number, waiting: number) {
    const active = Math.max(0, total - idle);

    // Update Prometheus gauges
    prometheus.gauge('db_pool_total_connections', total);
    prometheus.gauge('db_pool_idle_connections', idle);
    prometheus.gauge('db_pool_waiting_requests', waiting);
    prometheus.gauge('db_pool_active_connections', active);

    // Also add a lightweight database metric record
    this.addDatabaseMetric({
      activeConnections: active,
      totalQueries: 0,
      slowQueries: 0,
      avgQueryTime: 0,
      errors: 0
    });
  }

  public reportDbLogQueueMetrics(
    pending: number,
    active: number,
    dropped: number,
    rateLimited: number,
    persisted: number,
    failed: number
  ) {
    prometheus.gauge('db_log_queue_pending', pending);
    prometheus.gauge('db_log_queue_active', active);
    prometheus.setCounter('db_log_queue_dropped_total', dropped);
    prometheus.setCounter('db_log_rate_limited_total', rateLimited);
    prometheus.setCounter('db_log_persisted_total', persisted);
    prometheus.setCounter('db_log_failed_total', failed);
  }

  public reportDbLogPoolMetrics(total: number, idle: number, waiting: number) {
    prometheus.gauge('db_log_pool_total_connections', total);
    prometheus.gauge('db_log_pool_idle_connections', idle);
    prometheus.gauge('db_log_pool_waiting_requests', waiting);
    prometheus.gauge('db_log_pool_active_connections', Math.max(0, total - idle));
  }

  public reportExternalApiRequest(
    provider: string,
    statusCode: number | undefined,
    durationMs: number,
    failed = false
  ) {
    const labels = { provider };
    prometheus.counter('external_api_requests_total', labels);
    prometheus.histogram('external_api_request_duration_ms', durationMs, labels);
    if (failed || statusCode === undefined || statusCode >= 400) {
      prometheus.counter('external_api_errors_total', labels);
    }
  }

  public reportRedisMemory(
    connected: boolean,
    usedMemoryBytes: number | null,
    maxMemoryBytes: number | null,
    evictionPolicy?: string
  ) {
    prometheus.gauge('redis_connected', connected ? 1 : 0);
    if (usedMemoryBytes !== null) {
      prometheus.gauge('redis_memory_used_bytes', usedMemoryBytes);
    }
    if (maxMemoryBytes !== null) {
      prometheus.gauge('redis_memory_max_bytes', maxMemoryBytes);
    }
    if (evictionPolicy) {
      prometheus.gauge('redis_eviction_policy_noeviction', evictionPolicy === 'noeviction' ? 1 : 0);
    }
  }

  public recordCronJobEvent(
    job: string,
    outcome: 'started' | 'completed' | 'failed' | 'missed' | 'overlap' | 'skipped' | 'max_reached',
    durationMs?: number
  ) {
    prometheus.counter('scheduled_job_events_total', { job, outcome });
    if (durationMs !== undefined) {
      prometheus.gauge('scheduled_job_last_duration_ms', durationMs, { job });
    }
  }

  public reportEventLoopDelay(p95LagMs: number, maxLagMs: number) {
    prometheus.gauge('event_loop_delay_ms_p95', p95LagMs);
    prometheus.gauge('event_loop_delay_ms_max', maxLagMs);
  }

  public addBusinessMetric(metric: BusinessMetrics) {
    this.metrics.business.push({
      ...metric,
      timestamp: Date.now()
    } as any);
  }

  private getAverageResponseTime(): number {
    if (this.responseTimes.length === 0) return 0;
    const sum = this.responseTimes.reduce((acc, time) => acc + time, 0);
    return sum / this.responseTimes.length;
  }

  private cleanOldMetrics() {
    const oneDayAgo = Date.now() - (24 * 60 * 60 * 1000);

  this.metrics.requests = this.metrics.requests.filter((m: RequestMetrics) => m.timestamp > oneDayAgo);
  this.metrics.system = this.metrics.system.filter((m: SystemMetrics) => m.timestamp > oneDayAgo);
  this.metrics.database = this.metrics.database.filter((m: DatabaseMetrics & { timestamp: number }) => m.timestamp > oneDayAgo);
  this.metrics.business = this.metrics.business.filter((m: BusinessMetrics & { timestamp: number }) => m.timestamp > oneDayAgo);

    // Reset counters periodically
    this.responseTimes = this.responseTimes.slice(-1000); // Keep last 1000 response times
  }

  public getMetrics() {
    return {
      ...this.metrics,
      summary: {
        totalRequests: this.requestCount,
        totalErrors: this.errorCount,
        errorRate: this.requestCount > 0 ? (this.errorCount / this.requestCount) * 100 : 0,
        avgResponseTime: this.getAverageResponseTime(),
        activeConnections: this.activeConnections,
        uptime: process.uptime()
      }
    };
  }

  public getHealthScore(): number {
    const metrics = this.getMetrics();
    let score = 100;

    // Deduct points for high error rate
    if (metrics.summary.errorRate > 5) score -= 20;
    else if (metrics.summary.errorRate > 1) score -= 10;

    // Deduct points for slow response times
    if (metrics.summary.avgResponseTime > 1000) score -= 20;
    else if (metrics.summary.avgResponseTime > 500) score -= 10;

    // Deduct points for high memory usage
    const heapUsagePercent = getHeapUsageSummary().usagePercent;
    if (heapUsagePercent > 85) score -= 20;
    else if (heapUsagePercent > 70) score -= 10;

    // Update health score in Prometheus
    prometheus.gauge('application_health_score', score);

    return Math.max(0, score);
  }

  public getPrometheusMetrics(): string {
    return prometheus.getMetrics();
  }

  public addBusinessMetrics(metrics: any) {
    // Add business metrics to Prometheus
    prometheus.gauge('business_active_users', metrics.activeUsers);
    prometheus.gauge('business_total_transactions', metrics.totalTransactions);
    prometheus.gauge('business_total_volume_usd', metrics.totalVolumeUSD);
    prometheus.gauge('business_total_proposals', metrics.totalProposals);
    prometheus.gauge('business_active_vaults', metrics.activeVaults);
    prometheus.gauge('business_total_staked', metrics.totalStaked);

    this.addBusinessMetric(metrics);
  }

  // Worker-specific metrics helpers
  public recordWorkerProcessed(count: number = 1, labels?: Record<string, string>) {
    try {
      prometheus.counter('worker_payouts_processed_total', labels);
      if (count > 1) {
        // approximate multiple increments by calling counter multiple times
        for (let i = 1; i < count; i++) prometheus.counter('worker_payouts_processed_total', labels);
      }
    } catch (err) {
      logger.debug('Failed to record worker processed metric', { error: String(err) });
    }
  }

  public recordWorkerDuration(ms: number, labels?: Record<string, string>) {
    try {
      prometheus.histogram('worker_payout_processing_ms', ms, labels);
    } catch (err) {
      logger.debug('Failed to record worker duration metric', { error: String(err) });
    }
  }

  public recordWorkerFailure(labels?: Record<string, string>) {
    try {
      prometheus.counter('worker_payouts_failed_total', labels);
    } catch (err) {
      logger.debug('Failed to record worker failure metric', { error: String(err) });
    }
  }
}

export const metricsCollector = MetricsCollector.getInstance();