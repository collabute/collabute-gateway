import { Injectable, Logger } from '@nestjs/common';
import { DrizzleService } from '@/database/drizzle.service';
import { mcpAuditLogs } from '@/database/schema';

interface LogInput {
  requestId: string;
  method: string;
  toolName?: string;
  status: 'success' | 'error';
  errorCode?: string;
  latencyMs: number;
  resultSizeBytes?: number;
  metadata?: Record<string, unknown>;
  organizationId: string;
  userId: string;
}

@Injectable()
export class McpAuditService {
  private readonly logger = new Logger(McpAuditService.name);

  constructor(private readonly drizzle: DrizzleService) {}

  async log(input: LogInput): Promise<void> {
    try {
      await this.drizzle.db.insert(mcpAuditLogs).values({
        requestId: input.requestId,
        method: input.method,
        toolName: input.toolName ?? null,
        status: input.status,
        errorCode: input.errorCode ?? null,
        latencyMs: input.latencyMs,
        resultSizeBytes: input.resultSizeBytes ?? null,
        metadata: input.metadata ?? {},
        organizationId: input.organizationId,
        userId: input.userId,
      });
    } catch (error) {
      this.logger.warn(`Failed to write MCP audit log: ${String(error)}`);
    }
  }
}

