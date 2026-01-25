export interface UserNode {
  id: string;
  email: string;
  name: string | null;
  embedding?: number[];
  createdAt: string;
  lastActiveAt?: string;
}

export interface OrganizationNode {
  id: string;
  name: string;
  slug?: string;
  createdAt: string;
}

export interface MeetingNode {
  id: string;
  title: string;
  summary?: string;
  embedding?: number[];
  status: string;
  source?: string;
  startTime: string;
  endTime?: string;
  organizationId: string;
  createdAt: string;
}

export interface DecisionNode {
  id: string;
  title: string;
  description: string;
  decisionType: 'technical' | 'process' | 'resource' | 'strategic';
  confidence: number;
  embedding?: number[];
  status: 'proposed' | 'made' | 'implemented' | 'reversed';
  madeAt: string;
  implementedAt?: string;
  organizationId: string;
}

export interface TaskNode {
  id: string;
  externalId?: string;
  externalKey?: string;
  title: string;
  description?: string;
  status: string;
  priority: string;
  embedding?: number[];
  organizationId: string;
  createdAt: string;
  completedAt?: string;
}

export interface ConversationNode {
  id: string;
  type: 'desktop_chat' | 'slack_thread' | 'api';
  channelId?: string;
  threadTs?: string;
  organizationId: string;
  userId: string;
  startedAt: string;
  lastMessageAt?: string;
}

export interface MessageNode {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  embedding?: number[];
  timestamp: string;
  conversationId: string;
}

export interface TopicNode {
  id: string;
  name: string;
  description?: string;
  embedding?: number[];
  organizationId: string;
  createdAt: string;
  lastMentionedAt?: string;
}

export interface AITraceNode {
  id: string;
  traceType: 'chat' | 'suggestion_generation' | 'summary' | 'decision_extraction';
  model: string;
  input: string;
  output: string;
  inputTokens?: number;
  outputTokens?: number;
  duration?: number;
  userId: string;
  organizationId: string;
  timestamp: string;
}

export interface ToolCallNode {
  id: string;
  toolName: string;
  arguments: Record<string, unknown>;
  result?: Record<string, unknown>;
  duration?: number;
  success: boolean;
  traceId: string;
  timestamp: string;
}

export interface ActionNode {
  id: string;
  actionType: string;
  metadata: Record<string, unknown>;
  timestamp: string;
  userId: string;
  organizationId: string;
  targetType?: string;
  targetId?: string;
}

export interface OutcomeNode {
  id: string;
  description: string;
  outcomeType: 'positive' | 'negative' | 'neutral' | 'mixed';
  metrics?: Record<string, unknown>;
  recordedAt: string;
  embedding?: number[];
}

export interface TranscriptSegmentNode {
  id: string;
  text: string;
  embedding?: number[];
  speakerLabel?: string;
  startTime: number;
  endTime: number;
  meetingId: string;
}

export type ContextNode =
  | UserNode
  | OrganizationNode
  | MeetingNode
  | DecisionNode
  | TaskNode
  | ConversationNode
  | MessageNode
  | TopicNode
  | AITraceNode
  | ToolCallNode
  | ActionNode
  | OutcomeNode
  | TranscriptSegmentNode;
