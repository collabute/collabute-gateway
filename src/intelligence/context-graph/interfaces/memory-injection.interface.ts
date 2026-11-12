import type { OrganizationContextData } from '../services/org-context.service';
import type {
  DecisionContext,
  MeetingContext,
  TaskContext,
  TopicContext,
} from '../services/context-store.service';
import type { BehaviorAdaptationProfile } from './behavior-learning.interface';
import type { AgentMemory, AgentMemoryUserContext } from './agent-memory.interface';
import type {
  MemoryReadPurpose,
  UserMemoryIndex,
} from '@/intelligence/user-memory/user-memory.types';

export const MEMORY_INTENTS = [
  'chat',
  'qa',
  'summary',
  'title',
  'topic_extraction',
  'decision_extraction',
  'suggestion_ai',
  'suggestion_generation',
  'triage',
  'message_evaluation',
  'calendar_reminder',
  'cross_domain_general',
] as const;

export type MemoryIntentType = (typeof MEMORY_INTENTS)[number];

export interface MemoryInjectionRequest {
  userId: string;
  organizationId: string;
  intentType: MemoryIntentType;
  query?: string;
  embedding?: number[];
  meetingId?: string;
  channelId?: string;
  /**
   * `background` for reads no person is waiting on (briefings, meeting-prep
   * facts): durable memories are returned but not marked as used, so they
   * still age out of the per-user cap. Defaults to `interactive`.
   */
  purpose?: MemoryReadPurpose;
}

export interface UserPatternData {
  priorityBias?: 'increase' | 'decrease';
  prefersVerbStartTitles?: boolean;
  averageModificationRate?: number;
  suppressedRules?: string[];
  boostedRules?: string[];
  acceptanceRateByRule?: Record<string, number>;
}

export interface MemoryTrace {
  id: string;
  type: 'meeting' | 'decision' | 'topic' | 'task' | 'outcome';
  title: string;
  date: string;
  /** Key phrase this memory informed (optional, for inline trace matching) */
  phrase?: string;
}

export interface MemoryInjectionResponse {
  /** Pre-formatted markdown to append to system prompt */
  systemPromptAddendum: string;
  structuredContext: {
    orgContext?: OrganizationContextData;
    recentDecisions?: DecisionContext[];
    relatedMeetings?: MeetingContext[];
    relatedTopics?: TopicContext[];
    userPatterns?: UserPatternData;
    relatedTasks?: TaskContext[];
    behaviorProfile?: BehaviorAdaptationProfile;
  };
  confidence: number;
  sources: string[];
  /** Lightweight metadata about each memory source used, for UI attribution */
  traces: MemoryTrace[];
  /** Durable user-specific memories extracted from earlier conversations. */
  memories?: AgentMemory[];
  userContext?: AgentMemoryUserContext | null;
  /**
   * Every memory the user has, one line each (`name (type): description`),
   * capped at about 200 entries / 25 KB so callers can put it in the prompt
   * every turn and fetch full bodies by name. Only set by the Postgres memory
   * store, for chat and qa intents.
   */
  memoryIndex?: UserMemoryIndex;
}
