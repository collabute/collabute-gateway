import { PosthogAnalyticsService } from '@/intelligence/ai/posthog-analytics.service';
import type { UserPreferenceData } from '@/intelligence/context-graph/interfaces/user-preference.interface';
import type { PersonalDigest, TeamInsights } from '@/intelligence/insight-engine/insight-engine.types';

export const GATEWAY_ANALYTICS_EVENTS = {
  SIGNUP_STARTED_EMAIL: 'Signup_Started_Email',
  SIGNUP_FAILED_INVALID_EMAIL: 'Signup_Failed_InvalidEmail',
  SIGNUP_COMPLETED_PROFILE: 'Signup_Completed_Profile',
  INSIGHT_DISPLAYED: 'Insight_Displayed',
  INSIGHT_CLICKED: 'Insight_Clicked',
  INSIGHT_ACTED_UPON: 'Insight_Acted_Upon',
  RECOMMENDATION_DISPLAYED: 'Recommendation_Displayed',
  RECOMMENDATION_ACCEPTED: 'Recommendation_Accepted',
  RECOMMENDATION_REJECTED: 'Recommendation_Rejected',
  PATTERN_DETECTED_MEETING_OVERLOAD: 'Pattern_Detected_MeetingOverload',
  PATTERN_DETECTED_LOW_ENGAGEMENT: 'Pattern_Detected_LowEngagement',
  PATTERN_DETECTED_HIGH_EFFICIENCY: 'Pattern_Detected_HighEfficiency',
  PATTERN_DETECTED_BLOCKER: 'Pattern_Detected_Blocker',
  PERSONALIZATION_BEHAVIOR_LEARNED: 'Personalization_BehaviorLearned',
  PERSONALIZATION_PREFERENCE_APPLIED: 'Personalization_PreferenceApplied',
  PERSONALIZATION_BEHAVIOR_EVENT_RECORDED: 'Personalization_BehaviorEventRecorded',
  PERSONALIZATION_BEHAVIOR_EVENT_BATCH_RECORDED: 'Personalization_BehaviorEventBatchRecorded',
  PERSONALIZATION_BEHAVIOR_PROFILE_APPLIED: 'Personalization_BehaviorProfileApplied',
  API_KEY_GENERATED: 'API_Key_Generated',
  API_KEY_REVOKED: 'API_Key_Revoked',
  API_REQUEST_MADE: 'API_Request_Made',
  API_REQUEST_FAILED: 'API_Request_Failed',
  WEBHOOK_TRIGGERED: 'Webhook_Triggered',
  WEBHOOK_FAILED: 'Webhook_Failed',
} as const;

export type GatewayAnalyticsEvent =
  (typeof GATEWAY_ANALYTICS_EVENTS)[keyof typeof GATEWAY_ANALYTICS_EVENTS];

type TrackGatewayEventInput = {
  event: GatewayAnalyticsEvent;
  distinctId?: string;
  organizationId?: string | null;
  traceId?: string;
  properties?: Record<string, unknown>;
};

type PatternEvent =
  | typeof GATEWAY_ANALYTICS_EVENTS.PATTERN_DETECTED_MEETING_OVERLOAD
  | typeof GATEWAY_ANALYTICS_EVENTS.PATTERN_DETECTED_LOW_ENGAGEMENT
  | typeof GATEWAY_ANALYTICS_EVENTS.PATTERN_DETECTED_HIGH_EFFICIENCY
  | typeof GATEWAY_ANALYTICS_EVENTS.PATTERN_DETECTED_BLOCKER;

export function trackGatewayEvent(
  analytics: PosthogAnalyticsService,
  input: TrackGatewayEventInput,
): void {
  if (!analytics.isEnabled()) {
    return;
  }

  analytics.capture({
    event: input.event,
    distinctId: input.distinctId,
    traceId: input.traceId,
    groups: input.organizationId ? { organization: input.organizationId } : undefined,
    properties: {
      ...(input.organizationId ? { organizationId: input.organizationId } : {}),
      ...input.properties,
    },
  });
}

export function hasMeaningfulPreferences(
  preferences: UserPreferenceData | null | undefined,
): boolean {
  if (!preferences) {
    return false;
  }

  return (
    preferences.totalSends > 0 ||
    preferences.totalSkips > 0 ||
    preferences.suppressedRules.length > 0 ||
    preferences.boostedRules.length > 0 ||
    Object.keys(preferences.acceptanceRateByRule).length > 0
  );
}

export function buildPreferenceAnalyticsSignature(preferences: UserPreferenceData): string {
  return JSON.stringify(sortValue(preferences));
}

export function inferPatternEvents(input: {
  digest?: PersonalDigest | null;
  teamInsights?: TeamInsights | null;
}): PatternEvent[] {
  const events = new Set<PatternEvent>();
  const { digest, teamInsights } = input;

  if (digest && digest.meetings.total >= 8) {
    events.add(GATEWAY_ANALYTICS_EVENTS.PATTERN_DETECTED_MEETING_OVERLOAD);
  }

  if (teamInsights && teamInsights.meetingEfficiency.totalMeetings >= 12) {
    events.add(GATEWAY_ANALYTICS_EVENTS.PATTERN_DETECTED_MEETING_OVERLOAD);
  }

  if (
    teamInsights &&
    (teamInsights.followThroughRate <= 0.35 ||
      teamInsights.meetingEfficiency.decisionsPerMeeting <= 0.25)
  ) {
    events.add(GATEWAY_ANALYTICS_EVENTS.PATTERN_DETECTED_LOW_ENGAGEMENT);
  }

  if (
    teamInsights &&
    teamInsights.followThroughRate >= 0.8 &&
    teamInsights.meetingEfficiency.decisionsPerMeeting >= 0.75
  ) {
    events.add(GATEWAY_ANALYTICS_EVENTS.PATTERN_DETECTED_HIGH_EFFICIENCY);
  }

  if (
    (digest && digest.decisions.orphaned > 0) ||
    (teamInsights && teamInsights.orphanedDecisions.length > 0)
  ) {
    events.add(GATEWAY_ANALYTICS_EVENTS.PATTERN_DETECTED_BLOCKER);
  }

  return [...events];
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return [...value]
      .map((item) => sortValue(item))
      .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
  }

  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, nested]) => [key, sortValue(nested)]),
    );
  }

  return value;
}
