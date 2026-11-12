import { Injectable, Logger } from '@nestjs/common';
import { ContextStoreService } from '@/intelligence/context-graph/services/context-store.service';
import type { DecisionLifecycle, DecisionLifecycleStatus } from '../insight-engine.types';

@Injectable()
export class DecisionTrackerService {
  private readonly logger = new Logger(DecisionTrackerService.name);

  constructor(private readonly store: ContextStoreService) {}

  /**
   * Decisions with their source meeting and who made them. No table links a
   * task back to the decision it came from, so every decision counts as
   * orphaned (needing a follow-up), as it did in the graph.
   */
  async listDecisions(
    organizationId: string,
    options?: { status?: DecisionLifecycleStatus; limit?: number; userId?: string },
  ): Promise<DecisionLifecycle[]> {
    try {
      const decisions = await this.store.organizationDecisions({
        organizationId,
        ...(options?.userId ? { userId: options.userId } : {}),
        limit: options?.limit ?? 50,
      });
      const lifecycles = decisions.map(
        (decision): DecisionLifecycle => ({
          id: decision.id,
          title: decision.title,
          description: decision.description,
          decisionType: decision.decisionType,
          status: 'orphaned',
          madeAt: decision.madeAt,
          madeBy: decision.madeBy ?? null,
          meetingId: decision.meetingTitle ? (decision.sourceId ?? null) : null,
          meetingTitle: decision.meetingTitle ?? null,
          linkedTaskIds: [],
          hasFollowUp: false,
        }),
      );
      return options?.status
        ? lifecycles.filter((decision) => decision.status === options.status)
        : lifecycles;
    } catch (error) {
      this.logger.error('Failed to list decisions', error);
      return [];
    }
  }
}
