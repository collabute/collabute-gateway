import { Controller, Get, Logger } from '@nestjs/common';
import { DrizzleService } from '@/database/drizzle.service';
import { ConfigService } from '@/config/config.service';
import { Public } from '@/common/decorators/public.decorator';
import { sql } from 'drizzle-orm';

interface HealthResponse {
  status: 'healthy' | 'unhealthy';
  timestamp: string;
  uptime: number;
  checks: {
    database: 'healthy' | 'unhealthy';
    backend: 'healthy' | 'unhealthy';
  };
}

@Controller()
export class HealthController {
  private readonly logger = new Logger(HealthController.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly configService: ConfigService,
  ) {}

  @Get('/healthz')
  @Public()
  simpleHealth(): { status: string } {
    return { status: 'ok' };
  }

  @Get('/gateway-health')
  @Public()
  async gatewayHealth(): Promise<HealthResponse> {
    const checks = {
      database: await this.checkDatabase(),
      backend: await this.checkBackend(),
    };

    const status = checks.database === 'healthy' && checks.backend === 'healthy'
      ? 'healthy'
      : 'unhealthy';

    return {
      status,
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      checks,
    };
  }

  private async checkDatabase(): Promise<'healthy' | 'unhealthy'> {
    try {
      await this.drizzle.db.execute(sql`SELECT 1`);
      return 'healthy';
    } catch (error) {
      this.logger.error('Database health check failed:', error);
      return 'unhealthy';
    }
  }

  private async checkBackend(): Promise<'healthy' | 'unhealthy'> {
    try {
      const backendUrl = this.configService.get('BACKEND_URL');
      const response = await fetch(`${backendUrl}/healthz`, {
        method: 'GET',
        signal: AbortSignal.timeout(5000),
      });

      return response.ok ? 'healthy' : 'unhealthy';
    } catch (error) {
      this.logger.error('Backend health check failed:', error);
      return 'unhealthy';
    }
  }
}
