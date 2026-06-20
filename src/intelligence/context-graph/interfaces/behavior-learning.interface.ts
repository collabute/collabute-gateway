export const BEHAVIOR_EVENT_CATEGORIES = [
  'feature_usage',
  'navigation',
  'ai_suggestion_confirmation',
  'ai_suggestion_correction',
  'ai_suggestion_outcome',
  'dismissal',
] as const;

export type BehaviorEventCategory = (typeof BEHAVIOR_EVENT_CATEGORIES)[number];

export const BEHAVIOR_EVENT_SOURCES = ['desktop', 'mobile', 'web', 'service', 'mcp'] as const;

export type BehaviorEventSource = (typeof BEHAVIOR_EVENT_SOURCES)[number];

export interface BehaviorEventInput {
  eventType: string;
  category: BehaviorEventCategory;
  source?: BehaviorEventSource;
  surface?: string;
  targetType?: string;
  targetId?: string;
  sessionId?: string;
  occurredAt?: string;
  metadata?: Record<string, unknown>;
}

export interface BehaviorEventRecord {
  eventType: string;
  category: BehaviorEventCategory;
  source: BehaviorEventSource;
  surface?: string | null;
  targetType?: string | null;
  targetId?: string | null;
  sessionId?: string | null;
  occurredAt: Date;
  metadata?: Record<string, unknown> | null;
}

export interface BehaviorSummary {
  featureUsage: Record<string, number>;
  navigation: Record<string, number>;
  confirmations: number;
  corrections: number;
  dismissals: number;
  preferredSurfaces: string[];
  topFeatures: string[];
}

export type TrustOutcome = 'accepted' | 'edited' | 'dismissed';

export type TrustLevel = 'learning' | 'low' | 'medium' | 'high';

export type TrustPolicy = 'ask_first' | 'confirm_preview' | 'auto_execute_reversible';

export interface TrustOutcomeSummary {
  accepted: number;
  edited: number;
  dismissed: number;
  total: number;
  windowDays: number;
}

export interface TrustProfile {
  score: number;
  level: TrustLevel;
  policy: TrustPolicy;
  reasons: string[];
  outcomes: TrustOutcomeSummary;
  requirements: {
    minOutcomesRequired: number;
    minActiveDaysRequired: number;
  };
}

export interface TrustOutcomeInput {
  outcome: TrustOutcome;
  actionKind: string;
  surface: string;
  toolRisk?: 'read' | 'mutate_internal' | 'mutate_external' | 'destructive';
  provider?: string;
  targetType?: string;
  targetId?: string;
  autoExecuted?: boolean;
  metadata?: Record<string, unknown>;
  occurredAt?: string;
}

export interface TrustEvaluationInput {
  actionKind: string;
  surface: string;
  toolRisk: 'read' | 'mutate_internal' | 'mutate_external' | 'destructive';
  provider?: string;
  reversible: boolean;
  destructive?: boolean;
  bulk?: boolean;
  ambiguous?: boolean;
  confidence?: number;
}

export interface AutonomyDecision {
  allowed: boolean;
  mode: 'ask_first' | 'confirm_preview' | 'auto_execute';
  reason: string;
  reasons: string[];
  trust: TrustProfile;
}

export interface BehaviorResponseStyle {
  detailLevel: 'concise' | 'balanced' | 'detailed';
  proactivity: 'low' | 'medium' | 'high';
  confirmationHandling: 'normal' | 'ask_before_actions' | 'proceed_when_reversible';
  evidenceStyle: 'normal' | 'evidence_first';
}

export interface BehaviorAdaptationProfile {
  status: 'insufficient_data' | 'ready';
  userId: string;
  organizationId: string;
  generatedAt: string;
  observedDays: number;
  activeDays: number;
  eventCount: number;
  minEventsRequired: number;
  minObservedDaysRequired: number;
  minActiveDaysRequired: number;
  eligibleAt?: string;
  summary: BehaviorSummary;
  trust: TrustProfile;
  responseStyle: BehaviorResponseStyle;
  systemPromptAddendum: string;
}

export const BEHAVIOR_LEARNING_SERVICE = Symbol('BEHAVIOR_LEARNING_SERVICE');

export interface BehaviorLearningReader {
  getReadyAdaptationProfile(
    userId: string,
    organizationId: string,
  ): Promise<BehaviorAdaptationProfile | null>;
}

export interface BehaviorLearningWriter extends BehaviorLearningReader {
  recordEvents(
    userId: string,
    organizationId: string,
    events: BehaviorEventInput[],
  ): Promise<{ recorded: number }>;
  recordTrustOutcome(
    userId: string,
    organizationId: string,
    outcome: TrustOutcomeInput,
  ): Promise<{ recorded: number; trust: TrustProfile }>;
  evaluateAutonomy(
    userId: string,
    organizationId: string,
    input: TrustEvaluationInput,
  ): Promise<AutonomyDecision>;
  getAdaptationProfile(userId: string, organizationId: string): Promise<BehaviorAdaptationProfile>;
}
