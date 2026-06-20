import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { ConfigService } from '@/core/config/config.service';
import { McpAuditService } from './mcp-audit.service';

@Injectable()
export class McpMaintenanceService {
  private readonly logger = new Logger(McpMaintenanceService.name);

  constructor(
    private readonly auditService: McpAuditService,
    private readonly configService: ConfigService,
  ) {}

  @Cron(CronExpression.EVERY_DAY_AT_2AM)
  async purgeOldMcpAuditLogs(): Promise<void> {
    const retentionDays = this.configService.get('MCP_AUDIT_RETENTION_DAYS');

    try {
      const deleted = await this.auditService.purgeOlderThan(retentionDays);
      if (deleted > 0) {
        this.logger.log(`Purged ${deleted} MCP audit log rows older than ${retentionDays} day(s)`);
      }
    } catch (error) {
      this.logger.warn(`Failed to purge MCP audit logs: ${String(error)}`);
    }
  }
}
