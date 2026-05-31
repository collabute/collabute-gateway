import { Injectable, Logger } from '@nestjs/common';

export interface RetrievalStageTimes {
  scopeValidationMs: number;
  expansionMs: number;
  embeddingMs: number;
  retrievalMs: number;
  rerankMs: number;
  fallbackMs: number;
}

@Injectable()
export class RetrievalMetricsService {
  private readonly logger = new Logger(RetrievalMetricsService.name);

  logRequestMetrics(input: {
    requestId: string;
    organizationId: string;
    userId: string;
    contextScope: string;
    meetingId?: string;
    resultCount: number;
    fallbackUsed: boolean;
    latencyMs: number;
    stages: RetrievalStageTimes;
  }): void {
    this.logger.log(
      JSON.stringify({
        event: 'retrieval.request.completed',
        requestId: input.requestId,
        orgId: input.organizationId,
        userId: input.userId,
        scope: input.contextScope,
        meetingId: input.meetingId,
        resultCount: input.resultCount,
        fallbackUsed: input.fallbackUsed,
        latencyMs: input.latencyMs,
        stages: input.stages,
      }),
    );
  }

  logError(input: {
    requestId: string;
    code: string;
    message: string;
    details?: Record<string, unknown>;
  }): void {
    this.logger.error(
      JSON.stringify({
        event: 'retrieval.request.error',
        requestId: input.requestId,
        code: input.code,
        message: input.message,
        details: input.details,
      }),
    );
  }
}
