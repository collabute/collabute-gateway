import type { BriefingProfile } from '@/core/common/briefing-profiles';

/** Decision lifecycle status derived from context graph + Linear cross-reference */
export type DecisionLifecycleStatus =
  | 'made'
  | 'task-created'
  | 'in-progress'
  | 'completed'
  | 'orphaned';

export interface DecisionLifecycle {
  id: string;
  title: string;
  description: string;
  decisionType: string;
  status: DecisionLifecycleStatus;
  madeAt: string;
  madeBy: string | null;
  meetingId: string | null;
  meetingTitle: string | null;
  linkedTaskIds: string[];
  /** Whether this decision has at least one associated task */
  hasFollowUp: boolean;
}

export interface DecisionTimeline {
  decision: DecisionLifecycle;
  events: DecisionTimelineEvent[];
}

export interface DecisionTimelineEvent {
  type: 'decided' | 'task-created' | 'task-started' | 'task-completed' | 'mentioned';
  timestamp: string;
  description: string;
  referenceId?: string;
}

export interface TopicCluster {
  name: string;
  description: string | null;
  meetingCount: number;
  meetings: { id: string; title: string; date: string }[];
  decisions: { id: string; title: string; status: string }[];
  status: 'recurring' | 'trending' | 'stalled' | 'resolved';
  firstMentioned: string;
  lastMentioned: string;
}

export interface PersonalDigest {
  userId: string;
  periodStart: string;
  periodEnd: string;
  meetings: {
    total: number;
    titles: string[];
  };
  decisions: {
    total: number;
    withFollowUp: number;
    orphaned: number;
  };
  tasks: {
    created: number;
    completed: number;
    pending: number;
  };
  recurringTopics: string[];
  highlights: string[];
  recommendations: string[];
}

// ─── Memory Analytics Types ──────────────────────────────────

export interface OrgMemoryProfile {
  terminology: string[];
  commonTopics: string[];
  decisionFramework: string;
  communicationPreferences: Record<string, unknown>;
  priorityBias: string;
  lastUpdated: string;
}

export interface MemoryHealth {
  totalNodes: number;
  nodesByType: { type: string; count: number; avgWeight: number }[];
  tierDistribution: { tier: string; count: number }[];
  expiringIn7Days: number;
  embeddingCoverage: { withEmbedding: number; withoutEmbedding: number };
}

export interface FeedbackStats {
  totalOutcomes: number;
  overallAcceptanceRate: number;
  byRule: { ruleId: string; sent: number; skipped: number; rate: number }[];
}

export interface PreferenceDrift {
  ruleId: string;
  currentRate: number;
  previousRate: number;
  direction: 'improving' | 'declining' | 'stable';
  volume: number;
}

export interface MemoryDashboard {
  profile: OrgMemoryProfile;
  health: MemoryHealth;
  feedback: FeedbackStats;
  drift: PreferenceDrift[];
}

// ─── Existing Types ─────────────────────────────────────────

export interface TeamInsights {
  organizationId: string;
  periodStart: string;
  periodEnd: string;
  meetingEfficiency: {
    totalMeetings: number;
    totalDecisions: number;
    decisionsPerMeeting: number;
  };
  followThroughRate: number;
  topicTrends: TopicCluster[];
  orphanedDecisions: DecisionLifecycle[];
  memberActivity: {
    userId: string;
    name: string | null;
    meetingsAttended: number;
    decisionsMade: number;
    tasksCompleted: number;
  }[];
}

export type MorningBriefingFreshness = 'cached' | 'generated' | 'stale';

export interface MorningBriefingSource {
  type: 'task' | 'meeting' | 'decision' | 'blocker' | 'topic';
  id: string;
  title: string;
  url?: string;
}

export interface MorningBriefingAction {
  id: string;
  title: string;
  reason: string;
  priority: 'urgent' | 'high' | 'medium';
  actionType:
    | 'review_blocker'
    | 'respond_decision'
    | 'prioritize_task'
    | 'triage_backlog'
    | 'follow_up'
    | 'schedule_discussion';
  cta: {
    label: string;
    targetType: 'task' | 'meeting' | 'decision' | 'chat';
    targetId?: string;
    prompt?: string;
  };
  sources: MorningBriefingSource[];
  confidence: number;
}

export interface MorningBriefingPendingDecision {
  id: string;
  title: string;
  question: string;
  requestedByName: string | null;
  sourceMeetingId: string | null;
  sources: Array<{ type: 'meeting' | 'decision'; id: string; title: string }>;
}

export interface MorningBriefingResponse {
  id: string;
  localDate: string;
  timezone: string;
  generatedAt: string;
  freshness: MorningBriefingFreshness;
  actions: MorningBriefingAction[];
  activeBlockerCount: number;
  pendingDecision: MorningBriefingPendingDecision | null;
}

export interface DailyBriefingResponse extends MorningBriefingResponse {
  profile: BriefingProfile;
  profileLabel: 'Product Manager' | 'CTO' | 'CEO' | 'Founder';
  title: string;
}

export type ProactiveDeckSlot = 'morning' | 'afternoon' | 'night';

export type ProactiveCardKind =
  | 'info'
  | 'action'
  | 'decision'
  | 'command'
  | 'meeting_prep'
  | 'continuation'
  | 'project_task';

export type ProjectHealthSignal = 'on_track' | 'at_risk' | 'blocked';

export interface ProactiveBlockerSourceMeeting {
  id: string;
  title: string;
  dateLabel?: string;
}

export interface ProactiveProjectTaskContent {
  projectId: string;
  projectName: string;
  provider: 'linear' | 'jira';
  health: ProjectHealthSignal;
  sprintStatus: string;
  sprintDetail?: string;
  topBlocker?: {
    id: string;
    title: string;
    description?: string;
    sourceMeeting?: ProactiveBlockerSourceMeeting;
  };
  overdueCount: number;
  openTaskCount: number;
  noDueCount: number;
  unassignedCount: number;
  unattendedCount: number;
  staleUnattendedCount: number;
}

export type BlockerEscalationIntegrationStatus = 'connected' | 'missing';

export interface BlockerEscalationPrepareRequest {
  blockerId: string;
  projectId: string;
  provider: 'linear' | 'jira';
}

export interface BlockerEscalationMeetingContext {
  id: string;
  title: string;
  dateLabel?: string;
  snippets: string[];
}

export interface BlockerEscalationTaskPreview {
  type: 'task_preview';
  action: 'create';
  pendingId: string;
  task: {
    title: string;
    description?: string;
    priority?: string;
    assigneeEmail?: string;
    assigneeName?: string;
    dueDate?: string;
  };
  requiresConfirmation: boolean;
  error?: string;
}

export interface BlockerEscalationPrepareResponse {
  sessionId: string;
  integrations: {
    taskProvider: BlockerEscalationIntegrationStatus;
    slack: BlockerEscalationIntegrationStatus;
  };
  meetingContext?: BlockerEscalationMeetingContext;
  taskPreview: BlockerEscalationTaskPreview;
}

export interface BlockerEscalationSlackDraftRequest {
  ticketKey: string;
  ticketUrl: string;
  ticketTitle: string;
  blockerTitle: string;
  meetingTitle?: string;
}

export interface BlockerEscalationSlackDraftResponse {
  slackSuggestionId: string;
  recipientName: string;
  recipientType: 'user' | 'channel';
  message: string;
  whySuggested?: string;
}

export interface ProactiveCalendarAttendee {
  email: string;
  displayName: string | null;
  avatarUrl: string | null;
}

export interface ProactiveCalendarEventContent {
  eventId: string;
  title: string;
  startTime: string;
  endTime: string;
  location?: string | null;
  meetingUrl?: string | null;
  attendees: ProactiveCalendarAttendee[];
  attendeeCount: number;
  timeLabel: string;
  dateLabel: string;
}

export interface ProactiveCardRichContent {
  projectTask?: ProactiveProjectTaskContent;
  calendar?: ProactiveCalendarEventContent;
}

export type ProactiveCardPriority = 'critical' | 'high' | 'normal' | 'low';

export type ProactiveCardSourceType =
  | 'meeting'
  | 'calendar'
  | 'slack'
  | 'linear'
  | 'jira'
  | 'integration'
  | 'mcp'
  | 'chat'
  | 'memory';

export interface ProactiveCardSource {
  type: string;
  id: string;
  title: string;
  url?: string;
}

export interface ProactiveCardTarget {
  label?: string;
  targetType:
    | 'task'
    | 'meeting'
    | 'calendar'
    | 'integration_settings'
    | 'chat'
    | 'mcp_setup'
    | 'url';
  targetId?: string;
  prompt?: string;
  url?: string;
}

export interface ProactiveCard {
  id: string;
  kind: ProactiveCardKind;
  title: string;
  body: string;
  priority: ProactiveCardPriority;
  confidence: number;
  sourceTypes: ProactiveCardSourceType[];
  sources: ProactiveCardSource[];
  cta?: ProactiveCardTarget;
  clickTarget: ProactiveCardTarget;
  richContent?: ProactiveCardRichContent;
}

export interface ProactiveDeckResponse {
  id: string;
  profile: BriefingProfile;
  profileLabel: 'Product Manager' | 'CTO' | 'CEO' | 'Founder';
  localDate: string;
  timezone: string;
  slot: ProactiveDeckSlot;
  generatedAt: string;
  freshness: MorningBriefingFreshness;
  featuredCard: ProactiveCard | null;
  cards: ProactiveCard[];
  projectTaskCards: ProactiveCard[];
}
