import { Injectable, Logger } from '@nestjs/common';
import { RedisService } from '@/core/redis/redis.service';
import type {
  ContextEvent,
  MeetingCompletedEvent,
  DecisionExtractedEvent,
  ChatCompletedEvent,
  SuggestionReviewedEvent,
  UserActionEvent,
  SuggestionFeedbackEvent,
  FeedbackProcessedEvent,
  RecommendationGeneratedEvent,
  BlockerSignalEvent,
  DecisionRequestEvent,
} from '../interfaces';

const CONTEXT_GRAPH_CHANNEL = 'context-graph-events';

@Injectable()
export class ContextPublisherService {
  private readonly logger = new Logger(ContextPublisherService.name);

  constructor(private readonly redis: RedisService) {}

  private async publish(event: ContextEvent): Promise<void> {
    if (!this.redis.isAvailable()) {
      this.logger.warn('Redis not available - context event not published');
      return;
    }

    try {
      const payload = JSON.stringify(event);
      // Publish to channel for real-time processing
      await this.redis.publish(CONTEXT_GRAPH_CHANNEL, payload);
      // Also persist for durability (failed events can be replayed)
      await this.redis.set(
        `${CONTEXT_GRAPH_CHANNEL}:${event.type}:${Date.now()}`,
        payload,
        3600, // 1 hour TTL for event persistence
      );
      this.logger.debug(`Published context event: ${event.type}`);
    } catch (error) {
      this.logger.error(`Failed to publish context event: ${event.type}`, error);
    }
  }

  async publishMeetingCompleted(data: MeetingCompletedEvent['data']): Promise<void> {
    await this.publish({
      type: 'meeting.completed',
      timestamp: new Date().toISOString(),
      data,
    });
  }

  async publishDecisionExtracted(data: DecisionExtractedEvent['data']): Promise<void> {
    await this.publish({
      type: 'decision.extracted',
      timestamp: new Date().toISOString(),
      data,
    });
  }

  async publishChatCompleted(data: ChatCompletedEvent['data']): Promise<void> {
    await this.publish({
      type: 'chat.completed',
      timestamp: new Date().toISOString(),
      data,
    });
  }

  async publishSuggestionReviewed(data: SuggestionReviewedEvent['data']): Promise<void> {
    await this.publish({
      type: 'suggestion.reviewed',
      timestamp: new Date().toISOString(),
      data,
    });
  }

  async publishUserAction(data: UserActionEvent['data']): Promise<void> {
    await this.publish({
      type: 'user.action',
      timestamp: new Date().toISOString(),
      data,
    });
  }

  async publishSuggestionFeedback(data: SuggestionFeedbackEvent['data']): Promise<void> {
    await this.publish({
      type: 'suggestion.feedback',
      timestamp: new Date().toISOString(),
      data,
    });
  }

  async publishFeedbackProcessed(data: FeedbackProcessedEvent['data']): Promise<void> {
    await this.publish({
      type: 'feedback.processed',
      timestamp: new Date().toISOString(),
      data,
    });
  }

  async publishRecommendationGenerated(data: RecommendationGeneratedEvent['data']): Promise<void> {
    await this.publish({
      type: 'recommendation.generated',
      timestamp: new Date().toISOString(),
      data,
    });
  }

  async publishBlockerSignal(data: BlockerSignalEvent['data']): Promise<void> {
    await this.publish({
      type: 'blocker.signal',
      timestamp: new Date().toISOString(),
      data,
    });
  }

  async publishDecisionRequest(data: DecisionRequestEvent['data']): Promise<void> {
    await this.publish({
      type: 'decision.requested',
      timestamp: new Date().toISOString(),
      data,
    });
  }
}
