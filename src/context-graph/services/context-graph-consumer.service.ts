import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { RedisService } from '@/redis/redis.service';
import { Neo4jService } from '../neo4j.service';
import type {
  ContextEvent,
  MeetingCompletedEvent,
  DecisionExtractedEvent,
  ChatCompletedEvent,
  SuggestionReviewedEvent,
  UserActionEvent,
  SlackConversationEvent,
  SlackAgentCompletedEvent,
  TopicExtractedEvent,
  TranscriptSegmentData,
} from '../interfaces';

const CONTEXT_GRAPH_CHANNEL = 'context-graph-events';

@Injectable()
export class ContextGraphConsumerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ContextGraphConsumerService.name);

  constructor(
    private readonly redis: RedisService,
    private readonly neo4j: Neo4jService,
  ) {}

  async onModuleInit(): Promise<void> {
    if (!this.redis.isAvailable() || !this.neo4j.isAvailable()) {
      this.logger.warn('Redis or Neo4j not available - context graph consumer disabled');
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
        default: {
          // Handle unknown event types gracefully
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

    await this.neo4j.runWriteQuery(
      `
      // Create or update Meeting node
      MERGE (m:Meeting {id: $meetingId})
      SET m.title = $title,
          m.summary = $summary,
          m.status = 'COMPLETED',
          m.startTime = $startTime,
          m.endTime = $endTime,
          m.organizationId = $orgId,
          m.embedding = $embedding,
          m.updatedAt = datetime()

      // Link to Organization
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
          {
            meetingId,
            userId: participantId,
          },
        );
      }
    }

    // Add transcript segments (batch for performance)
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
          speakerLabel: seg.speakerLabel
        })
        CREATE (m)-[:HAS_SEGMENT]->(s)
        `,
        {
          meetingId,
          segments: segmentBatch.map((s: TranscriptSegmentData) => ({
            id: s.id,
            text: s.text,
            startTime: s.startTime,
            endTime: s.endTime,
            speakerLabel: s.speakerLabel || null,
          })),
        },
      );
    }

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

    await this.neo4j.runWriteQuery(
      `
      // Create Decision node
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
          d.updatedAt = datetime()

      // Link to Organization
      WITH d
      MERGE (o:Organization {id: $orgId})
      MERGE (d)-[:BELONGS_TO]->(o)

      // Link to source (Meeting or Conversation)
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
      },
    );

    // Link decision maker
    if (madeByUserId) {
      await this.neo4j.runWriteQuery(
        `
        MATCH (d:Decision {id: $decisionId})
        MERGE (u:User {id: $madeBy})
        MERGE (u)-[:MADE]->(d)
        `,
        {
          decisionId: id,
          madeBy: madeByUserId,
        },
      );
    }

    // Link users who agreed
    if (agreedByUserIds?.length) {
      for (const userId of agreedByUserIds) {
        await this.neo4j.runWriteQuery(
          `
          MATCH (d:Decision {id: $decisionId})
          MERGE (u:User {id: $userId})
          MERGE (u)-[:AGREED_WITH]->(d)
          `,
          {
            decisionId: id,
            userId,
          },
        );
      }
    }

    // Link to topics
    if (topicIds?.length) {
      for (const topicId of topicIds) {
        await this.neo4j.runWriteQuery(
          `
          MATCH (d:Decision {id: $decisionId})
          MERGE (t:Topic {id: $topicId})
          MERGE (d)-[:RELATES_TO]->(t)
          `,
          {
            decisionId: id,
            topicId,
          },
        );
      }
    }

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

    // Create AITrace node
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
          t.createdAt = datetime()

      // Link to Organization
      WITH t
      MERGE (o:Organization {id: $orgId})
      MERGE (t)-[:BELONGS_TO]->(o)

      // Link to User
      WITH t
      MERGE (u:User {id: $userId})
      MERGE (u)-[:INVOKED]->(t)

      // Link to Conversation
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

    // Create ToolCall nodes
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

    // Link to context sources (meetings, decisions, etc.)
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

    // Create Outcome node to track suggestion review patterns
    await this.neo4j.runWriteQuery(
      `
      // Create Outcome node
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
        createdAt: datetime()
      })

      // Link to User who reviewed
      WITH o
      MERGE (u:User {id: $userId})
      MERGE (u)-[:REVIEWED]->(o)

      // Link to Organization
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

    // Link to source Meeting if exists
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

    // Create Task node if a task was created
    if (createdExternalTaskId && action === 'approved') {
      await this.neo4j.runWriteQuery(
        `
        MATCH (o:Outcome {id: $outcomeId})
        MERGE (t:Task {externalId: $externalId})
        SET t.externalKey = $externalKey,
            t.organizationId = $orgId,
            t.createdAt = datetime()
        MERGE (t)-[:CREATED_FROM]->(o)

        // Also link task to user who created it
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

      // Create ASSIGNED_TO relationship if assignee provided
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

    this.logger.log(`Created Outcome node for suggestion ${suggestionId}: ${action}`);
  }

  private async handleUserAction(event: UserActionEvent): Promise<void> {
    const { id, userId, organizationId, actionType, metadata, targetType, targetId } = event.data;

    await this.neo4j.runWriteQuery(
      `
      // Create Action node
      CREATE (a:Action {
        id: $actionId,
        actionType: $actionType,
        targetType: $targetType,
        targetId: $targetId,
        metadata: $metadata,
        organizationId: $orgId,
        userId: $userId,
        createdAt: datetime()
      })

      // Link to User
      WITH a
      MERGE (u:User {id: $userId})
      MERGE (u)-[:PERFORMED]->(a)

      // Link to Organization
      WITH a
      MERGE (o:Organization {id: $orgId})
      MERGE (a)-[:BELONGS_TO]->(o)

      // Link to target entity if it exists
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
      },
    );

    this.logger.debug(`Created Action node: ${id}`);
  }

  private async handleSlackConversation(event: SlackConversationEvent): Promise<void> {
    const { conversationId, organizationId, channelId, threadTs, userId, channelType } = event.data;

    await this.neo4j.runWriteQuery(
      `
      // Create or update Conversation node with Slack metadata
      MERGE (c:Conversation {id: $conversationId})
      SET c.type = 'slack',
          c.channelId = $channelId,
          c.threadTs = $threadTs,
          c.channelType = $channelType,
          c.organizationId = $orgId,
          c.createdAt = COALESCE(c.createdAt, datetime()),
          c.updatedAt = datetime()

      // Link to Organization
      WITH c
      MERGE (o:Organization {id: $orgId})
      MERGE (c)-[:BELONGS_TO]->(o)

      // Link to initiating User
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

    // Create AITrace node with Slack metadata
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
          t.createdAt = datetime()

      // Link to Organization
      WITH t
      MERGE (o:Organization {id: $orgId})
      MERGE (t)-[:BELONGS_TO]->(o)

      // Link to User
      WITH t
      MERGE (u:User {id: $userId})
      MERGE (u)-[:INVOKED]->(t)

      // Link to Conversation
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

    // Create ToolCall nodes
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

    // Link to context sources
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
      }
    }

    this.logger.log(`Created Slack AITrace node: ${traceId}`);
  }

  private async handleTopicExtracted(event: TopicExtractedEvent): Promise<void> {
    const { topics, meetingId, organizationId } = event.data;

    for (const topic of topics) {
      await this.neo4j.runWriteQuery(
        `
        // Create Topic node with embedding
        MERGE (t:Topic {id: $topicId})
        SET t.name = $name,
            t.description = $description,
            t.embedding = $embedding,
            t.organizationId = $orgId,
            t.createdAt = COALESCE(t.createdAt, datetime()),
            t.updatedAt = datetime()

        // Link to Meeting via DISCUSSED
        WITH t
        MATCH (m:Meeting {id: $meetingId})
        MERGE (m)-[:DISCUSSED]->(t)

        // Link to Organization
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
}
