import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { RedisService } from '@/core/redis/redis.service';
import { DrizzleService } from '@/database/drizzle.service';
import {
  contextBlockerSignals,
  contextDecisionRequests,
  contextDecisions,
  contextSuggestionOutcomes,
} from '@/database/schema/context-memory';
import { OrgContextService } from './org-context.service';
import type {
  ContextEvent,
  DecisionExtractedEvent,
  SuggestionReviewedEvent,
  SuggestionFeedbackEvent,
  BlockerSignalEvent,
  DecisionRequestEvent,
} from '../interfaces';

const CONTEXT_GRAPH_CHANNEL = 'context-graph-events';

/** An event for an id another org owns must not move or overwrite that row. */
function withoutOrganization<T extends { organizationId: string }>(
  values: T,
): Omit<T, 'organizationId'> {
  const { organizationId: _organizationId, ...rest } = values;
  return rest;
}

/**
 * Stores the org memory carried by `context-graph-events` (published by this
 * gateway, task-service and communication-service) in Postgres: decisions,
 * blockers, decision requests and suggestion outcomes. Meetings, topics,
 * tasks and feedback already have their own tables, and chat traces and app
 * clicks were never read back, so those events are ignored.
 */
@Injectable()
export class ContextGraphConsumerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ContextGraphConsumerService.name);

  constructor(
    private readonly redis: RedisService,
    private readonly drizzle: DrizzleService,
    private readonly orgContext: OrgContextService,
  ) {}

  async onModuleInit(): Promise<void> {
    if (!this.redis.isAvailable()) {
      this.logger.warn('Redis not available - context event consumer disabled');
      return;
    }

    await this.redis.subscribe(CONTEXT_GRAPH_CHANNEL, this.handleMessage.bind(this));
    this.logger.log('Context event consumer started');
  }

  async onModuleDestroy(): Promise<void> {
    if (this.redis.isAvailable()) {
      await this.redis.unsubscribe(CONTEXT_GRAPH_CHANNEL);
    }
  }

  private handleMessage(_channel: string, message: string): void {
    try {
      const event = JSON.parse(message) as ContextEvent;
      void this.processEvent(event);
    } catch (error) {
      this.logger.error('Failed to parse context event', error);
    }
  }

  private async processEvent(event: ContextEvent): Promise<void> {
    this.logger.debug(`Processing context event: ${event.type}`);

    try {
      switch (event.type) {
        case 'meeting.completed':
          void this.orgContext.onMeetingCompleted(event.data.organizationId);
          break;
        case 'decision.extracted':
          await this.handleDecisionExtracted(event as DecisionExtractedEvent);
          break;
        case 'suggestion.reviewed':
          await this.handleSuggestionReviewed(event as SuggestionReviewedEvent);
          break;
        case 'suggestion.feedback':
          await this.handleSuggestionFeedback(event as SuggestionFeedbackEvent);
          break;
        case 'blocker.signal':
          await this.handleBlockerSignal(event as BlockerSignalEvent);
          break;
        case 'decision.requested':
          await this.handleDecisionRequest(event as DecisionRequestEvent);
          break;
        default:
          this.logger.debug(`Ignored context event: ${(event as { type: string }).type}`);
      }
    } catch (error) {
      this.logger.error(`Failed to process event ${(event as { type: string }).type}`, error);
    }
  }

  private async handleBlockerSignal(event: BlockerSignalEvent): Promise<void> {
    const data = event.data;
    const values = {
      organizationId: data.organizationId,
      title: data.title,
      description: data.description ?? '',
      severity: data.severity,
      status: 'ACTIVE',
      sourceType: data.sourceType ?? null,
      sourceId: data.sourceId ?? null,
      detectedBy: data.detectedBy ?? null,
      evidenceSnippet: data.evidenceSnippet ?? null,
      detectedAt: new Date(event.timestamp),
    };
    await this.drizzle.db
      .insert(contextBlockerSignals)
      .values({ id: data.id, ...values })
      .onConflictDoUpdate({
        target: contextBlockerSignals.id,
        set: withoutOrganization(values),
        setWhere: eq(contextBlockerSignals.organizationId, data.organizationId),
      });

    void this.orgContext.onMeetingCompleted(data.organizationId);
    this.logger.log(`Stored blocker signal ${data.id}`);
  }

  private async handleDecisionRequest(event: DecisionRequestEvent): Promise<void> {
    const data = event.data;
    const values = {
      organizationId: data.organizationId,
      title: data.title,
      question: data.question ?? '',
      status: 'OPEN',
      sourceMeetingId: data.sourceMeetingId ?? null,
      sourceDecisionId: data.sourceDecisionId ?? null,
      requestedByUserId: data.requestedByUserId ?? null,
      requestedByName: data.requestedByName ?? null,
      requestedForUserId: data.requestedForUserId ?? null,
      requestedForProfile: data.requestedForProfile ?? null,
      requestedAt: new Date(event.timestamp),
    };
    await this.drizzle.db
      .insert(contextDecisionRequests)
      .values({ id: data.id, ...values })
      .onConflictDoUpdate({
        target: contextDecisionRequests.id,
        set: withoutOrganization(values),
        setWhere: eq(contextDecisionRequests.organizationId, data.organizationId),
      });

    void this.orgContext.onDecisionExtracted(data.organizationId);
    this.logger.log(`Stored decision request ${data.id}`);
  }

  private async handleDecisionExtracted(event: DecisionExtractedEvent): Promise<void> {
    const data = event.data;
    const values = {
      organizationId: data.organizationId,
      title: data.title,
      description: data.description ?? '',
      decisionType: data.decisionType,
      confidence: data.confidence,
      status: 'ACTIVE',
      memoryTier: data.confidence >= 0.6 ? 'long' : 'short',
      sourceType: data.sourceType,
      sourceId: data.sourceId ?? null,
      sourceQuote: data.sourceQuote ?? null,
      sourceSegmentId: data.sourceSegmentId ?? null,
      sourceStartTime: data.sourceStartTime ?? null,
      sourceEndTime: data.sourceEndTime ?? null,
      madeByUserId: data.madeByUserId ?? null,
      agreedByUserIds: data.agreedByUserIds ?? [],
      topicIds: data.topicIds ?? [],
      embedding: data.embedding?.length ? data.embedding : null,
      updatedAt: new Date(),
    };
    await this.drizzle.db
      .insert(contextDecisions)
      .values({ id: data.id, madeAt: new Date(), ...values })
      .onConflictDoUpdate({
        target: contextDecisions.id,
        set: withoutOrganization(values),
        setWhere: eq(contextDecisions.organizationId, data.organizationId),
      });

    void this.orgContext.onDecisionExtracted(data.organizationId);
    this.logger.log(`Stored decision ${data.id}`);
  }

  private async handleSuggestionReviewed(event: SuggestionReviewedEvent): Promise<void> {
    const data = event.data;
    await this.drizzle.db
      .insert(contextSuggestionOutcomes)
      .values({
        id: `${data.suggestionId}_outcome`,
        organizationId: data.organizationId,
        userId: data.userId,
        suggestionId: data.suggestionId,
        suggestionType: data.suggestionType ?? null,
        action: data.action,
        meetingId: data.sourceMeetingId ?? null,
        titleModified: data.modifications?.titleModified ?? false,
        priorityModified: data.modifications?.priorityModified ?? false,
        dueDateModified: data.modifications?.dueDateModified ?? false,
        assigneeModified: data.modifications?.assigneeModified ?? false,
      })
      .onConflictDoNothing({ target: contextSuggestionOutcomes.id });

    void this.orgContext.onSuggestionReviewed(data.organizationId);
    this.logger.log(`Stored outcome for suggestion ${data.suggestionId}: ${data.action}`);
  }

  private async handleSuggestionFeedback(event: SuggestionFeedbackEvent): Promise<void> {
    const data = event.data;
    await this.drizzle.db
      .insert(contextSuggestionOutcomes)
      .values({
        id: `${data.suggestionId}_feedback`,
        organizationId: data.organizationId,
        userId: data.userId,
        suggestionId: data.suggestionId,
        suggestionType: data.suggestionType ?? null,
        action: data.action,
        ruleId: data.ruleId,
      })
      .onConflictDoNothing({ target: contextSuggestionOutcomes.id });

    void this.orgContext.onSuggestionReviewed(data.organizationId);
    this.logger.log(
      `Stored feedback outcome for suggestion ${data.suggestionId}: ${data.action} rule=${data.ruleId}`,
    );
  }
}
