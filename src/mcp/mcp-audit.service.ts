import { Injectable, Logger } from '@nestjs/common';
import { lt } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import { mcpAuditLogs } from '@/database/schema';

interface LogInput {
  requestId: string;
  method: string;
  toolName?: string;
  clientId?: string;
  scopeSet?: string[];
  authFlow?: string;
  redactedArgsSummary?: Record<string, unknown>;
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
        clientId: input.clientId ?? null,
        scopeSet: input.scopeSet ?? [],
        authFlow: input.authFlow ?? null,
        redactedArgsSummary: input.redactedArgsSummary ?? null,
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

  async purgeOlderThan(days: number): Promise<number> {
    const safeDays = Number.isFinite(days) ? Math.max(1, Math.floor(days)) : 30;
    const cutoff = new Date(Date.now() - safeDays * 24 * 60 * 60 * 1000);

    const deleted = await this.drizzle.db
      .delete(mcpAuditLogs)
      .where(lt(mcpAuditLogs.createdAt, cutoff))
      .returning({ id: mcpAuditLogs.id });

    return deleted.length;
  }
}
