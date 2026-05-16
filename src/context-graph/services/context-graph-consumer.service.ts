import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { RedisService } from '@/redis/redis.service';
import { Neo4jService } from '../neo4j.service';
import { MemoryLifecycleService } from './memory-lifecycle.service';
import { OrgContextService } from './org-context.service';
import type {
  ContextEvent,
  MeetingCompletedEvent,
  DecisionExtractedEvent,
  ChatCompletedEvent,
  SuggestionReviewedEvent,
  SuggestionFeedbackEvent,
  FeedbackProcessedEvent,
  UserActionEvent,
  SlackConversationEvent,
  SlackAgentCompletedEvent,
  TopicExtractedEvent,
  TranscriptSegmentData,
} from '../interfaces';

const CONTEXT_GRAPH_CHANNEL = 'context-graph-events';

/** Duration strings for graph database TTL fields */
const LONG_TTL = 'P120D';
const SHORT_TTL = 'P10D';

@Injectable()
export class ContextGraphConsumerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ContextGraphConsumerService.name);

  constructor(
    private readonly redis: RedisService,
    private readonly neo4j: Neo4jService,
    private readonly memoryLifecycle: MemoryLifecycleService,
    private readonly orgContext: OrgContextService,
  ) {}

  async onModuleInit(): Promise<void> {
    if (!this.redis.isAvailable() || !this.neo4j.isAvailable()) {
      this.logger.warn('Redis or context graph not available - context graph consumer disabled');
      return;
    }

    await this.redis.subscribe(CONTEXT_GRAPH_CHANNEL, this.handleMessage.bind(this));
    this.logger.log('Context graph consumer started');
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
          await this.handleMeetingCompleted(event as MeetingCompletedEvent);
          break;
        case 'decision.extracted':
          await this.handleDecisionExtracted(event as DecisionExtractedEvent);
          break;
        case 'chat.completed':
          await this.handleChatCompleted(event as ChatCompletedEvent);
          break;
        case 'suggestion.reviewed':
          await this.handleSuggestionReviewed(event as SuggestionReviewedEvent);
          break;
        case 'user.action':
          await this.handleUserAction(event as UserActionEvent);
          break;
        case 'slack.conversation.created':
          await this.handleSlackConversation(event as SlackConversationEvent);
          break;
        case 'slack.agent.completed':
          await this.handleSlackAgentCompleted(event as SlackAgentCompletedEvent);
          break;
        case 'topic.extracted':
          await this.handleTopicExtracted(event as TopicExtractedEvent);
          break;
        case 'suggestion.feedback':
          await this.handleSuggestionFeedback(event as SuggestionFeedbackEvent);
          break;
        case 'feedback.processed':
          await this.handleFeedbackProcessed(event as FeedbackProcessedEvent);
          break;
        default: {
          const unknownEvent = event as { type: string };
          this.logger.debug(`Unhandled event type: ${unknownEvent.type}`);
        }
      }
    } catch (error) {
      this.logger.error(`Failed to process event ${(event as { type: string }).type}`, error);
    }
  }

  private async handleMeetingCompleted(event: MeetingCompletedEvent): Promise<void> {
    const {
      meetingId,
      organizationId,
      title,
      summary,
      embedding,
      startTime,
      endTime,
      participantIds,
      transcriptSegments,
    } = event.data;

    // Default weight 0.5 (moderate), will be updated by quality analysis
    const { weight, tier, ttl } = this.meetingMemoryDefaults();

    await this.neo4j.runWriteQuery(
      `
      MERGE (m:Meeting {id: $meetingId})
      SET m.title = $title,
          m.summary = $summary,
          m.status = 'COMPLETED',
          m.startTime = $startTime,
          m.endTime = $endTime,
          m.organizationId = $orgId,
          m.embedding = $embedding,
          m.memoryWeight = $weight,
          m.memoryTier = $tier,
          m.expiresAt = datetime() + duration($ttl),
          m.updatedAt = datetime()

      WITH m
      MERGE (o:Organization {id: $orgId})
      MERGE (m)-[:BELONGS_TO]->(o)

      RETURN m.id
      `,
      {
        meetingId,
        title,
        summary: summary || null,
        startTime,
        endTime,
        orgId: organizationId,
        embedding: embedding || null,
        weight,
        tier,
        ttl,
      },
    );

    // Add participants
    if (participantIds?.length) {
      for (const participantId of participantIds) {
        await this.neo4j.runWriteQuery(
          `
          MATCH (m:Meeting {id: $meetingId})
          MERGE (u:User {id: $userId})
          MERGE (u)-[:ATTENDED]->(m)
          `,
          { meetingId, userId: participantId },
        );
      }
    }

    // Add transcript segments with memory weights
    if (transcriptSegments?.length) {
      const segmentBatch = transcriptSegments.slice(0, 50);
      await this.neo4j.runWriteQuery(
        `
        MATCH (m:Meeting {id: $meetingId})
        UNWIND $segments AS seg
        CREATE (s:TranscriptSegment {
          id: seg.id,
          text: seg.text,
          startTime: seg.startTime,
          endTime: seg.endTime,
          speakerLabel: seg.speakerLabel,
          speakerId: seg.speakerId,
          memoryWeight: 0.3,
          memoryTier: 'short',
          expiresAt: datetime() + duration('${SHORT_TTL}')
        })
        CREATE (m)-[:HAS_SEGMENT]->(s)
        WITH s, seg
        FOREACH (_ IN CASE WHEN seg.speakerId IS NULL THEN [] ELSE [1] END |
          MERGE (u:User {id: seg.speakerId})
          MERGE (u)-[:SPOKE]->(s)
        )
        `,
        {
          meetingId,
          segments: segmentBatch.map((s: TranscriptSegmentData) => ({
            id: s.id,
            text: s.text,
            startTime: s.startTime,
            endTime: s.endTime,
            speakerLabel: s.speakerLabel || null,
            speakerId: s.speakerId || null,
          })),
        },
      );
    }

    // Trigger org context recalculation
    void this.orgContext.onMeetingCompleted(organizationId);

    this.logger.log(`Created Meeting node: ${meetingId}`);
  }

  private async handleDecisionExtracted(event: DecisionExtractedEvent): Promise<void> {
    const {
      id,
      organizationId,
      title,
      description,
      decisionType,
      confidence,
      embedding,
      sourceType,
      sourceId,
      madeByUserId,
      agreedByUserIds,
      topicIds,
    } = event.data;

    // Decision weight = confidence score
    const weight = confidence;
    const tier = weight >= 0.6 ? 'long' : 'short';
    const ttl = tier === 'long' ? LONG_TTL : SHORT_TTL;

    await this.neo4j.runWriteQuery(
      `
      MERGE (d:Decision {id: $decisionId})
      SET d.title = $title,
          d.description = $description,
          d.decisionType = $decisionType,
          d.confidence = $confidence,
          d.status = 'ACTIVE',
          d.madeAt = datetime(),
          d.organizationId = $orgId,
          d.embedding = $embedding,
          d.sourceType = $sourceType,
          d.sourceId = $sourceId,
          d.memoryWeight = $weight,
          d.memoryTier = $tier,
          d.expiresAt = datetime() + duration($ttl),
          d.updatedAt = datetime()

      WITH d
      MERGE (o:Organization {id: $orgId})
      MERGE (d)-[:BELONGS_TO]->(o)

      WITH d
      OPTIONAL MATCH (m:Meeting {id: $sourceId})
      FOREACH (_ IN CASE WHEN m IS NOT NULL THEN [1] ELSE [] END |
        MERGE (d)-[:MADE_DURING]->(m)
      )

      RETURN d.id
      `,
      {
        decisionId: id,
        title,
        description,
        decisionType,
        confidence,
        orgId: organizationId,
        embedding: embedding || null,
        sourceType,
        sourceId,
        weight,
        tier,
        ttl,
      },
    );

    if (madeByUserId) {
      await this.neo4j.runWriteQuery(
        `
        MATCH (d:Decision {id: $decisionId})
        MERGE (u:User {id: $madeBy})
        MERGE (u)-[:MADE]->(d)
        `,
        { decisionId: id, madeBy: madeByUserId },
      );
    }

    if (agreedByUserIds?.length) {
      for (const userId of agreedByUserIds) {
        await this.neo4j.runWriteQuery(
          `
          MATCH (d:Decision {id: $decisionId})
          MERGE (u:User {id: $userId})
          MERGE (u)-[:AGREED_WITH]->(d)
          `,
          { decisionId: id, userId },
        );
      }
    }

    if (topicIds?.length) {
      for (const topicId of topicIds) {
        await this.neo4j.runWriteQuery(
          `
          MATCH (d:Decision {id: $decisionId})
          MERGE (t:Topic {id: $topicId})
          MERGE (d)-[:RELATES_TO]->(t)
          `,
          { decisionId: id, topicId },
        );
      }
    }

    // Trigger org context recalculation
    void this.orgContext.onDecisionExtracted(organizationId);

    this.logger.log(`Created Decision node: ${id}`);
  }

  private async handleChatCompleted(event: ChatCompletedEvent): Promise<void> {
    const {
      traceId,
      conversationId,
      userId,
      organizationId,
      model,
      inputTokens,
      outputTokens,
      duration,
      toolCalls,
      contextSources,
    } = event.data;

    // AITrace: always short-term (operational data)
    await this.neo4j.runWriteQuery(
      `
      MERGE (t:AITrace {id: $traceId})
      SET t.traceType = 'chat',
          t.model = $model,
          t.inputTokens = $inputTokens,
          t.outputTokens = $outputTokens,
          t.duration = $duration,
          t.organizationId = $orgId,
          t.userId = $userId,
          t.conversationId = $conversationId,
          t.memoryWeight = 0.2,
          t.memoryTier = 'short',
          t.expiresAt = datetime() + duration('${SHORT_TTL}'),
          t.createdAt = datetime()

      WITH t
      MERGE (o:Organization {id: $orgId})
      MERGE (t)-[:BELONGS_TO]->(o)

      WITH t
      MERGE (u:User {id: $userId})
      MERGE (u)-[:INVOKED]->(t)

      WITH t
      MERGE (c:Conversation {id: $conversationId})
      SET c.organizationId = $orgId
      MERGE (t)-[:PART_OF]->(c)

      RETURN t.id
      `,
      {
        traceId,
        model,
        inputTokens: inputTokens || 0,
        outputTokens: outputTokens || 0,
        duration: duration || 0,
        orgId: organizationId,
        userId,
        conversationId,
      },
    );

    // ToolCall nodes: always short-term
    if (toolCalls?.length) {
      for (const tc of toolCalls) {
        await this.neo4j.runWriteQuery(
          `
          MATCH (t:AITrace {id: $traceId})
          CREATE (tc:ToolCall {
            id: $toolCallId,
            name: $name,
            arguments: $args,
            result: $result,
            duration: $duration,
            success: $success,
            memoryWeight: 0.2,
            memoryTier: 'short',
            expiresAt: datetime() + duration('${SHORT_TTL}'),
            createdAt: datetime()
          })
          CREATE (t)-[:CALLED]->(tc)
          `,
          {
            traceId,
            toolCallId: tc.id,
            name: tc.toolName,
            args: JSON.stringify(tc.arguments),
            result: tc.result ? JSON.stringify(tc.result) : null,
            duration: tc.duration || 0,
            success: tc.success,
          },
        );
      }
    }

    // Link to context sources + promote referenced nodes
    if (contextSources?.length) {
      for (const source of contextSources) {
        await this.neo4j.runWriteQuery(
          `
          MATCH (t:AITrace {id: $traceId})
          OPTIONAL MATCH (n {id: $sourceId})
          FOREACH (_ IN CASE WHEN n IS NOT NULL THEN [1] ELSE [] END |
            MERGE (t)-[:USED_CONTEXT {sourceType: $sourceType}]->(n)
          )
          `,
          {
            traceId,
            sourceId: source.id,
            sourceType: source.type,
          },
        );

        // Promote referenced nodes from short→long term
        void this.memoryLifecycle.promoteToLongTerm(source.id);
      }
    }

    this.logger.log(`Created AITrace node: ${traceId}`);
  }

  private async handleSuggestionReviewed(event: SuggestionReviewedEvent): Promise<void> {
    const {
      suggestionId,
      organizationId,
      userId,
      action,
      suggestionType,
      originalConfidence,
      modifications,
      createdExternalTaskId,
      createdExternalTaskKey,
      rejectionReason,
      sourceMeetingId,
      assigneeUserId,
    } = event.data;

    // Outcome nodes: always long-term (feedback is valuable)
    await this.neo4j.runWriteQuery(
      `
      CREATE (o:Outcome {
        id: $suggestionId + '_outcome',
        suggestionId: $suggestionId,
        action: $action,
        suggestionType: $suggestionType,
        originalConfidence: $confidence,
        titleModified: $titleModified,
        descriptionModified: $descriptionModified,
        priorityModified: $priorityModified,
        dueDateModified: $dueDateModified,
        assigneeModified: $assigneeModified,
        rejectionReason: $rejectionReason,
        organizationId: $orgId,
        memoryWeight: 0.8,
        memoryTier: 'long',
        expiresAt: datetime() + duration('${LONG_TTL}'),
        createdAt: datetime()
      })

      WITH o
      MERGE (u:User {id: $userId})
      MERGE (u)-[:REVIEWED]->(o)

      WITH o
      MERGE (org:Organization {id: $orgId})
      MERGE (o)-[:BELONGS_TO]->(org)

      RETURN o.id
      `,
      {
        suggestionId,
        action,
        suggestionType,
        confidence: originalConfidence,
        titleModified: modifications?.titleModified ?? false,
        descriptionModified: modifications?.descriptionModified ?? false,
        priorityModified: modifications?.priorityModified ?? false,
        dueDateModified: modifications?.dueDateModified ?? false,
        assigneeModified: modifications?.assigneeModified ?? false,
        rejectionReason: rejectionReason || null,
        orgId: organizationId,
        userId,
      },
    );

    if (sourceMeetingId) {
      await this.neo4j.runWriteQuery(
        `
        MATCH (o:Outcome {id: $outcomeId})
        MATCH (m:Meeting {id: $meetingId})
        MERGE (o)-[:ORIGINATED_FROM]->(m)
        `,
        {
          outcomeId: `${suggestionId}_outcome`,
          meetingId: sourceMeetingId,
        },
      );
    }

    if (createdExternalTaskId && action === 'approved') {
      await this.neo4j.runWriteQuery(
        `
        MATCH (o:Outcome {id: $outcomeId})
        MERGE (t:Task {externalId: $externalId})
        SET t.externalKey = $externalKey,
            t.organizationId = $orgId,
            t.memoryWeight = 0.6,
            t.memoryTier = 'long',
            t.expiresAt = datetime() + duration('${LONG_TTL}'),
            t.createdAt = datetime()
        MERGE (t)-[:CREATED_FROM]->(o)

        WITH t
        MERGE (u:User {id: $userId})
        MERGE (u)-[:CREATED]->(t)
        `,
        {
          outcomeId: `${suggestionId}_outcome`,
          externalId: createdExternalTaskId,
          externalKey: createdExternalTaskKey || null,
          orgId: organizationId,
          userId,
        },
      );

      if (assigneeUserId) {
        await this.neo4j.runWriteQuery(
          `
          MATCH (t:Task {externalId: $externalId})
          MERGE (u:User {id: $assigneeId})
          MERGE (u)-[:ASSIGNED_TO]->(t)
          `,
          {
            externalId: createdExternalTaskId,
            assigneeId: assigneeUserId,
          },
        );
      }
    }

    // Trigger org context recalculation
    void this.orgContext.onSuggestionReviewed(organizationId);

    this.logger.log(`Created Outcome node for suggestion ${suggestionId}: ${action}`);
  }

  private async handleUserAction(event: UserActionEvent): Promise<void> {
    const { id, userId, organizationId, actionType, metadata, targetType, targetId } = event.data;

    // Action weight depends on target type
    const weight = targetType === 'Decision' || targetType === 'Task' ? 0.7 : 0.3;
    const tier = weight >= 0.6 ? 'long' : 'short';
    const ttl = tier === 'long' ? LONG_TTL : SHORT_TTL;

    await this.neo4j.runWriteQuery(
      `
      CREATE (a:Action {
        id: $actionId,
        actionType: $actionType,
        targetType: $targetType,
        targetId: $targetId,
        metadata: $metadata,
        organizationId: $orgId,
        userId: $userId,
        memoryWeight: $weight,
        memoryTier: $tier,
        expiresAt: datetime() + duration($ttl),
        createdAt: datetime()
      })

      WITH a
      MERGE (u:User {id: $userId})
      MERGE (u)-[:PERFORMED]->(a)

      WITH a
      MERGE (o:Organization {id: $orgId})
      MERGE (a)-[:BELONGS_TO]->(o)

      WITH a
      OPTIONAL MATCH (e)
      WHERE e.id = $targetId
      FOREACH (_ IN CASE WHEN e IS NOT NULL THEN [1] ELSE [] END |
        CREATE (a)-[:TARGETED]->(e)
      )

      RETURN a.id
      `,
      {
        actionId: id,
        actionType,
        targetType: targetType || null,
        targetId: targetId || null,
        metadata: metadata ? JSON.stringify(metadata) : null,
        orgId: organizationId,
        userId,
        weight,
        tier,
        ttl,
      },
    );

    this.logger.debug(`Created Action node: ${id}`);
  }

  private async handleSlackConversation(event: SlackConversationEvent): Promise<void> {
    const { conversationId, organizationId, channelId, threadTs, userId, channelType } = event.data;

    await this.neo4j.runWriteQuery(
      `
      MERGE (c:Conversation {id: $conversationId})
      SET c.type = 'slack',
          c.channelId = $channelId,
          c.threadTs = $threadTs,
          c.channelType = $channelType,
          c.organizationId = $orgId,
          c.memoryWeight = 0.4,
          c.memoryTier = 'short',
          c.expiresAt = datetime() + duration('${SHORT_TTL}'),
          c.createdAt = COALESCE(c.createdAt, datetime()),
          c.updatedAt = datetime()

      WITH c
      MERGE (o:Organization {id: $orgId})
      MERGE (c)-[:BELONGS_TO]->(o)

      WITH c
      MERGE (u:User {id: $userId})
      MERGE (u)-[:STARTED]->(c)

      RETURN c.id
      `,
      {
        conversationId,
        channelId,
        threadTs: threadTs || null,
        channelType,
        orgId: organizationId,
        userId,
      },
    );

    this.logger.log(`Created Slack Conversation node: ${conversationId}`);
  }

  private async handleSlackAgentCompleted(event: SlackAgentCompletedEvent): Promise<void> {
    const {
      traceId,
      conversationId,
      organizationId,
      userId,
      model,
      inputTokens,
      outputTokens,
      duration,
      toolCalls,
      contextSources,
      slackChannelId,
      slackThreadTs,
    } = event.data;

    // AITrace: always short-term
    await this.neo4j.runWriteQuery(
      `
      MERGE (t:AITrace {id: $traceId})
      SET t.traceType = 'slack_agent',
          t.model = $model,
          t.inputTokens = $inputTokens,
          t.outputTokens = $outputTokens,
          t.duration = $duration,
          t.organizationId = $orgId,
          t.userId = $userId,
          t.conversationId = $conversationId,
          t.slackChannelId = $slackChannelId,
          t.slackThreadTs = $slackThreadTs,
          t.memoryWeight = 0.2,
          t.memoryTier = 'short',
          t.expiresAt = datetime() + duration('${SHORT_TTL}'),
          t.createdAt = datetime()

      WITH t
      MERGE (o:Organization {id: $orgId})
      MERGE (t)-[:BELONGS_TO]->(o)

      WITH t
      MERGE (u:User {id: $userId})
      MERGE (u)-[:INVOKED]->(t)

      WITH t
      MERGE (c:Conversation {id: $conversationId})
      SET c.type = 'slack',
          c.channelId = $slackChannelId,
          c.threadTs = $slackThreadTs,
          c.organizationId = $orgId
      MERGE (t)-[:PART_OF]->(c)

      RETURN t.id
      `,
      {
        traceId,
        model,
        inputTokens: inputTokens || 0,
        outputTokens: outputTokens || 0,
        duration: duration || 0,
        orgId: organizationId,
        userId,
        conversationId,
        slackChannelId,
        slackThreadTs: slackThreadTs || null,
      },
    );

    // ToolCall nodes: always short-term
    if (toolCalls?.length) {
      for (const tc of toolCalls) {
        await this.neo4j.runWriteQuery(
          `
          MATCH (t:AITrace {id: $traceId})
          CREATE (tc:ToolCall {
            id: $toolCallId,
            name: $name,
            arguments: $args,
            result: $result,
            duration: $duration,
            success: $success,
            memoryWeight: 0.2,
            memoryTier: 'short',
            expiresAt: datetime() + duration('${SHORT_TTL}'),
            createdAt: datetime()
          })
          CREATE (t)-[:CALLED]->(tc)
          `,
          {
            traceId,
            toolCallId: tc.id,
            name: tc.toolName,
            args: JSON.stringify(tc.arguments),
            result: tc.result ? JSON.stringify(tc.result) : null,
            duration: tc.duration || 0,
            success: tc.success,
          },
        );
      }
    }

    if (contextSources?.length) {
      for (const source of contextSources) {
        await this.neo4j.runWriteQuery(
          `
          MATCH (t:AITrace {id: $traceId})
          OPTIONAL MATCH (n {id: $sourceId})
          FOREACH (_ IN CASE WHEN n IS NOT NULL THEN [1] ELSE [] END |
            MERGE (t)-[:USED_CONTEXT {sourceType: $sourceType}]->(n)
          )
          `,
          {
            traceId,
            sourceId: source.id,
            sourceType: source.type,
          },
        );

        void this.memoryLifecycle.promoteToLongTerm(source.id);
      }
    }

    this.logger.log(`Created Slack AITrace node: ${traceId}`);
  }

  private async handleTopicExtracted(event: TopicExtractedEvent): Promise<void> {
    const { topics, meetingId, organizationId } = event.data;

    for (const topic of topics) {
      // Topic weight starts at 0.5, recalculated by MemoryLifecycleService based on frequency
      await this.neo4j.runWriteQuery(
        `
        MERGE (t:Topic {id: $topicId})
        SET t.name = $name,
            t.description = $description,
            t.embedding = $embedding,
            t.organizationId = $orgId,
            t.memoryWeight = COALESCE(t.memoryWeight, 0.5),
            t.memoryTier = COALESCE(t.memoryTier, 'short'),
            t.expiresAt = COALESCE(t.expiresAt, datetime() + duration('${SHORT_TTL}')),
            t.createdAt = COALESCE(t.createdAt, datetime()),
            t.updatedAt = datetime()

        WITH t
        MATCH (m:Meeting {id: $meetingId})
        MERGE (m)-[:DISCUSSED]->(t)

        WITH t, m
        MATCH (m)<-[:ATTENDED]-(u:User)
        MERGE (u)-[r:DISCUSSED {meetingId: $meetingId}]->(t)
        ON CREATE SET r.createdAt = datetime()

        WITH t
        MERGE (o:Organization {id: $orgId})
        MERGE (t)-[:BELONGS_TO]->(o)

        RETURN t.id
        `,
        {
          topicId: topic.id,
          name: topic.name,
          description: topic.description,
          embedding: topic.embedding.length > 0 ? topic.embedding : null,
          meetingId,
          orgId: organizationId,
        },
      );
    }

    this.logger.log(`Created ${topics.length} Topic nodes for meeting ${meetingId}`);
  }

  private async handleSuggestionFeedback(event: SuggestionFeedbackEvent): Promise<void> {
    const { suggestionId, organizationId, userId, action, ruleId, suggestionType } = event.data;

    await this.neo4j.runWriteQuery(
      `
      CREATE (o:Outcome {
        id: $suggestionId + '_feedback',
        suggestionId: $suggestionId,
        action: $action,
        ruleId: $ruleId,
        suggestionType: $suggestionType,
        organizationId: $orgId,
        memoryWeight: 0.8,
        memoryTier: 'long',
        expiresAt: datetime() + duration('${LONG_TTL}'),
        createdAt: datetime()
      })

      WITH o
      MERGE (u:User {id: $userId})
      MERGE (u)-[:REVIEWED]->(o)

      WITH o
      MERGE (org:Organization {id: $orgId})
      MERGE (o)-[:BELONGS_TO]->(org)

      RETURN o.id
      `,
      {
        suggestionId,
        action,
        ruleId,
        suggestionType: suggestionType ?? null,
        orgId: organizationId,
        userId,
      },
    );

    // Trigger org context recalculation
    void this.orgContext.onSuggestionReviewed(organizationId);

    this.logger.log(
      `Created feedback Outcome for suggestion ${suggestionId}: ${action} rule=${ruleId}`,
    );
  }

  private async handleFeedbackProcessed(event: FeedbackProcessedEvent): Promise<void> {
    const { feedbackId, organizationId, sourceType, title, submittedByEmail, embedding } =
      event.data;

    // Skip if no embedding (semantic search requires it; backfill will add later)
    if (!embedding || embedding.length === 0) {
      this.logger.debug(`Feedback ${feedbackId} has no embedding, skipping graph upsert`);
      return;
    }

    await this.neo4j.runWriteQuery(
      `
      MERGE (f:Feedback {id: $feedbackId})
      SET f.organizationId = $orgId,
          f.sourceType = $sourceType,
          f.title = $title,
          f.submittedByEmail = $submittedByEmail,
          f.embedding = $embedding,
          f.updatedAt = datetime()

      WITH f
      MERGE (o:Organization {id: $orgId})
      MERGE (f)-[:BELONGS_TO]->(o)

      RETURN f.id
      `,
      {
        feedbackId,
        orgId: organizationId,
        sourceType,
        title,
        submittedByEmail: submittedByEmail ?? null,
        embedding,
      },
    );

    this.logger.log(`Upserted Feedback node ${feedbackId} for org ${organizationId}`);
  }

  /** Default memory assignment for meetings (moderate weight, reassigned by quality analysis) */
  private meetingMemoryDefaults() {
    return { weight: 0.5, tier: 'short' as const, ttl: SHORT_TTL };
  }
}
