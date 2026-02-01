/** Decision lifecycle status derived from Neo4j + Linear cross-reference */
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
