export interface TranscriptSegmentData {
  id: string;
  text: string;
  speakerLabel?: string;
  speakerId?: string;
  startTime: number;
  endTime: number;
}

export interface ToolCallData {
  id: string;
  toolName: string;
  arguments: Record<string, unknown>;
  result?: Record<string, unknown>;
  duration?: number;
  success: boolean;
}

export interface ContextSourceRef {
  type: 'meeting' | 'task' | 'conversation' | 'decision';
  id: string;
}

export interface MeetingCompletedEvent {
  type: 'meeting.completed';
  timestamp: string;
  data: {
    meetingId: string;
    organizationId: string;
    title: string;
    summary?: string;
    embedding?: number[];
    startTime: string;
    endTime: string;
    participantIds: string[];
    transcriptSegments?: TranscriptSegmentData[];
  };
}

export interface DecisionExtractedEvent {
  type: 'decision.extracted';
  timestamp: string;
  data: {
    id: string;
    organizationId: string;
    title: string;
    description: string;
    decisionType: 'technical' | 'process' | 'resource' | 'strategic';
    confidence: number;
    embedding?: number[];
    sourceType: 'meeting' | 'slack' | 'manual';
    sourceId: string;
    madeByUserId?: string;
    agreedByUserIds?: string[];
    topicIds?: string[];
    sourceQuote?: string;
    sourceSegmentId?: string;
    sourceStartTime?: number;
    sourceEndTime?: number;
  };
}

export interface ChatCompletedEvent {
  type: 'chat.completed';
  timestamp: string;
  data: {
    traceId: string;
    conversationId: string;
    userId: string;
    organizationId: string;
    model: string;
    input: string;
    output: string;
    inputTokens?: number;
    outputTokens?: number;
    duration?: number;
    toolCalls: ToolCallData[];
    contextSources: ContextSourceRef[];
  };
}

export interface SuggestionModifications {
  titleModified: boolean;
  descriptionModified: boolean;
  priorityModified: boolean;
  dueDateModified: boolean;
  assigneeModified: boolean;
}

export interface SuggestionReviewedEvent {
  type: 'suggestion.reviewed';
  timestamp: string;
  data: {
    suggestionId: string;
    organizationId: string;
    userId: string;
    action: 'approved' | 'rejected' | 'modified';
    suggestionType: string;
    originalConfidence: number;
    modifications?: SuggestionModifications;
    createdExternalTaskId?: string;
    createdExternalTaskKey?: string;
    rejectionReason?: string;
    sourceMeetingId?: string;
    assigneeUserId?: string;
  };
}

export interface UserActionEvent {
  type: 'user.action';
  timestamp: string;
  data: {
    id: string;
    userId: string;
    organizationId: string;
    actionType: string;
    metadata: Record<string, unknown>;
    targetType?: string;
    targetId?: string;
  };
}

export interface SlackConversationEvent {
  type: 'slack.conversation.created';
  timestamp: string;
  data: {
    conversationId: string;
    organizationId: string;
    channelId: string;
    threadTs: string;
    userId: string;
    channelType: 'im' | 'channel' | 'group';
  };
}

export interface SlackAgentCompletedEvent {
  type: 'slack.agent.completed';
  timestamp: string;
  data: {
    traceId: string;
    conversationId: string;
    organizationId: string;
    userId: string;
    model: string;
    input: string;
    output: string;
    inputTokens?: number;
    outputTokens?: number;
    duration?: number;
    toolCalls: ToolCallData[];
    contextSources: ContextSourceRef[];
    slackChannelId: string;
    slackThreadTs: string;
  };
}

export interface TopicData {
  id: string;
  name: string;
  description: string;
  embedding: number[];
}

export interface TopicExtractedEvent {
  type: 'topic.extracted';
  timestamp: string;
  data: {
    topics: TopicData[];
    meetingId: string;
    organizationId: string;
  };
}

export interface SuggestionFeedbackEvent {
  type: 'suggestion.feedback';
  timestamp: string;
  data: {
    suggestionId: string;
    organizationId: string;
    userId: string;
    action: 'sent' | 'skipped';
    ruleId: string;
    suggestionType?: string;
    channelId?: string;
  };
}

export interface FeedbackProcessedEvent {
  type: 'feedback.processed';
  timestamp: string;
  data: {
    feedbackId: string;
    organizationId: string;
    sourceType: string;
    title: string;
    extractedInsights?: {
      painPointCount?: number;
      featureRequestCount?: number;
      themes?: string[];
      sentiment?: string;
    };
    submittedByEmail?: string;
    embedding?: number[];
  };
}

export interface RecommendationGeneratedEvent {
  type: 'recommendation.generated';
  timestamp: string;
  data: {
    recommendationId: string;
    organizationId: string;
    title: string;
    recommendationType: string;
    priority: string;
    overallScore: number;
    supportingInsightIds: string[];
    supportingFeedbackIds: string[];
    generationBatchId?: string;
  };
}

export interface BlockerSignalEvent {
  type: 'blocker.signal';
  timestamp: string;
  data: {
    id: string;
    organizationId: string;
    title: string;
    description: string;
    severity: 'low' | 'medium' | 'high' | 'urgent';
    sourceType: 'meeting' | 'task' | 'decision';
    sourceId: string;
    detectedBy?: string;
    evidenceSnippet?: string;
  };
}

export interface DecisionRequestEvent {
  type: 'decision.requested';
  timestamp: string;
  data: {
    id: string;
    organizationId: string;
    title: string;
    question: string;
    sourceMeetingId?: string;
    sourceDecisionId?: string;
    requestedByUserId?: string;
    requestedByName?: string;
    requestedForUserId?: string;
    requestedForProfile?: 'pm' | 'cto' | 'ceo' | 'founder';
  };
}

export type ContextEvent =
  | MeetingCompletedEvent
  | DecisionExtractedEvent
  | ChatCompletedEvent
  | SuggestionReviewedEvent
  | UserActionEvent
  | SlackConversationEvent
  | SlackAgentCompletedEvent
  | TopicExtractedEvent
  | SuggestionFeedbackEvent
  | FeedbackProcessedEvent
  | RecommendationGeneratedEvent
  | BlockerSignalEvent
  | DecisionRequestEvent;

export function isMeetingCompletedEvent(event: ContextEvent): event is MeetingCompletedEvent {
  return event.type === 'meeting.completed';
}

export function isDecisionExtractedEvent(event: ContextEvent): event is DecisionExtractedEvent {
  return event.type === 'decision.extracted';
}

export function isChatCompletedEvent(event: ContextEvent): event is ChatCompletedEvent {
  return event.type === 'chat.completed';
}

export function isSuggestionReviewedEvent(event: ContextEvent): event is SuggestionReviewedEvent {
  return event.type === 'suggestion.reviewed';
}

export function isUserActionEvent(event: ContextEvent): event is UserActionEvent {
  return event.type === 'user.action';
}

export function isSlackConversationEvent(event: ContextEvent): event is SlackConversationEvent {
  return event.type === 'slack.conversation.created';
}

export function isSlackAgentCompletedEvent(event: ContextEvent): event is SlackAgentCompletedEvent {
  return event.type === 'slack.agent.completed';
}

export function isTopicExtractedEvent(event: ContextEvent): event is TopicExtractedEvent {
  return event.type === 'topic.extracted';
}

export function isSuggestionFeedbackEvent(event: ContextEvent): event is SuggestionFeedbackEvent {
  return event.type === 'suggestion.feedback';
}

export function isBlockerSignalEvent(event: ContextEvent): event is BlockerSignalEvent {
  return event.type === 'blocker.signal';
}

export function isDecisionRequestEvent(event: ContextEvent): event is DecisionRequestEvent {
  return event.type === 'decision.requested';
}
