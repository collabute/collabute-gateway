import { Controller, Get, Header, Logger } from '@nestjs/common';
import { DrizzleService } from '@/database/drizzle.service';
import { ConfigService } from '@/core/config/config.service';
import { Public } from '@/core/common/decorators/public.decorator';
import { sql } from 'drizzle-orm';

type ServiceHealth = 'healthy' | 'unhealthy' | 'unknown';

interface HealthResponse {
  status: 'healthy' | 'degraded' | 'unhealthy';
  timestamp: string;
  checks: {
    database: ServiceHealth;
    services: {
      meeting: ServiceHealth;
      task: ServiceHealth;
      communication: ServiceHealth;
    };
  };
}

// This endpoint is public and does real work per call (a DB query plus a
// fan-out to three services). Cache the computed result briefly so it cannot
// be used to amplify load — rapid/repeated callers reuse the last snapshot
// instead of re-running the checks.
const HEALTH_CACHE_TTL_MS = 10_000;

@Controller()
export class HealthController {
  private readonly logger = new Logger(HealthController.name);
  private healthCache: { at: number; payload: HealthResponse } | null = null;

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly configService: ConfigService,
  ) {}

  @Get('/healthz')
  @Public()
  simpleHealth(): { status: string } {
    return { status: 'ok' };
  }

  @Get('/health')
  @Public()
  simpleHealthAlias(): { status: string } {
    return { status: 'ok' };
  }

  @Get('/gateway-health')
  @Public()
  @Header('Cache-Control', 'public, max-age=10')
  async gatewayHealth(): Promise<HealthResponse> {
    if (
      this.healthCache &&
      Date.now() - this.healthCache.at < HEALTH_CACHE_TTL_MS
    ) {
      return this.healthCache.payload;
    }

    const [database, meeting, task, communication] = await Promise.all([
      this.checkDatabase(),
      this.checkService('MEETING_SERVICE_URL'),
      this.checkService('TASK_SERVICE_URL'),
      this.checkService('COMMUNICATION_SERVICE_URL'),
    ]);

    const services = { meeting, task, communication };
    const allServicesHealthy = Object.values(services).every((s) => s === 'healthy');
    const anyServiceUnhealthy = Object.values(services).some((s) => s === 'unhealthy');

    let status: 'healthy' | 'degraded' | 'unhealthy' = 'healthy';
    if (database === 'unhealthy') {
      status = 'unhealthy';
    } else if (anyServiceUnhealthy) {
      status = 'degraded';
    } else if (!allServicesHealthy) {
      status = 'degraded';
    }

    // Intentionally minimal public payload: no version or uptime, which leak
    // build fingerprint and restart timing without serving the status page.
    const payload: HealthResponse = {
      status,
      timestamp: new Date().toISOString(),
      checks: {
        database,
        services,
      },
    };

    this.healthCache = { at: Date.now(), payload };
    return payload;
  }

  private async checkDatabase(): Promise<ServiceHealth> {
    try {
      await this.drizzle.db.execute(sql`SELECT 1`);
      return 'healthy';
    } catch (error) {
      this.logger.error('Database health check failed:', error);
      return 'unhealthy';
    }
  }

  private async checkService(
    urlConfigKey: 'MEETING_SERVICE_URL' | 'TASK_SERVICE_URL' | 'COMMUNICATION_SERVICE_URL',
  ): Promise<ServiceHealth> {
    try {
      const serviceUrl = this.configService.get(urlConfigKey);
      if (!serviceUrl) {
        return 'unknown';
      }

      // Probe `/health`: it is the one endpoint every downstream service
      // exposes publicly. (`/healthz` is not registered on the task or
      // communication services, so probing it gave false "unhealthy" results.)
      const response = await fetch(`${serviceUrl}/health`, {
        method: 'GET',
        signal: AbortSignal.timeout(5000),
      });

      return response.ok ? 'healthy' : 'unhealthy';
    } catch {
      return 'unhealthy';
    }
  }
}
