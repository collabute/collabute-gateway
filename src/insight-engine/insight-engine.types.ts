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
