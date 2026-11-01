import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { McpConnectorsService } from './mcp-connectors.service';

/**
 * Periodic cleanup of connector OAuth leftovers that no connect for the same
 * user would ever sweep: expired pending grants (revoked at the vendor) and
 * expired or consumed OAuth states.
 */
@Injectable()
export class McpConnectorsMaintenanceService {
  private readonly logger = new Logger(McpConnectorsMaintenanceService.name);

  constructor(private readonly connectors: McpConnectorsService) {}

  @Cron(CronExpression.EVERY_10_MINUTES)
  async sweepExpired(): Promise<void> {
    try {
      const { states, pendingGrants } = await this.connectors.sweepExpired();
      if (states > 0 || pendingGrants > 0) {
        this.logger.log(
          `Swept ${states} MCP connector OAuth state(s) and ${pendingGrants} expired pending grant(s)`,
        );
      }
    } catch (error) {
      this.logger.error(`MCP connector sweep failed: ${String(error)}`);
    }
  }
}
