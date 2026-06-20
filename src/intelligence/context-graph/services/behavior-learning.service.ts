import { Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, gte } from 'drizzle-orm';
import { PosthogAnalyticsService } from '@/intelligence/ai/posthog-analytics.service';
import { GATEWAY_ANALYTICS_EVENTS, trackGatewayEvent } from '@/intelligence/analytics/collabute-analytics';
import { DrizzleService } from '@/database/drizzle.service';
import { behaviorEvents } from '@/database/schema';
import { RedisService } from '@/core/redis/redis.service';
import type {
  BehaviorAdaptationProfile,
  BehaviorEventInput,
  BehaviorEventRecord,
  BehaviorResponseStyle,
  BehaviorSummary,
  AutonomyDecision,
  TrustEvaluationInput,
  TrustOutcome,
  TrustOutcomeInput,
  TrustProfile,
} from '../interfaces/behavior-learning.interface';
import { ContextPublisherService } from './context-publisher.service';

const LOOKBACK_DAYS = 30;
const ACTIVE_WINDOW_DAYS = 7;
const MIN_EVENTS_FOR_ADAPTATION = 10;
const MIN_OBSERVED_DAYS_FOR_ADAPTATION = 7;
const MIN_ACTIVE_DAYS_FOR_ADAPTATION = 7;
const TRUST_LOOKBACK_DAYS = 30;
const MIN_TRUST_OUTCOMES = 6;
const MIN_TRUST_ACTIVE_DAYS = 2;
const PROFILE_CACHE_TTL_SECONDS = 5 * 60;
const MAX_BATCH_SIZE = 50;
const MAX_METADATA_KEYS = 32;
const MAX_ARRAY_ITEMS = 12;
const MAX_STRING_LENGTH = 300;
const DAY_MS = 24 * 60 * 60 * 1000;

const SENSITIVE_METADATA_KEYS = [
  /authorization/i,
  /access[_-]?token/i,
  /refresh[_-]?token/i,
  /secret/i,
  /password/i,
  /cookie/i,
  /email/i,
  /prompt/i,
  /message/i,
  /transcript/i,
  /content/i,
  /description/i,
  /body/i,
  /(^|[_-])text($|[_-])/i,
  /text$/i,
  /note/i,
  /question/i,
  /answer/i,
  /summary/i,
  /comment/i,
  /raw/i,
];

const POSTHOG_METADATA_DENY_KEYS = [
  ...SENSITIVE_METADATA_KEYS,
  /id$/i,
  /url/i,
  /query/i,
  /title/i,
  /name$/i,
];

type PersistedBehaviorEvent = typeof behaviorEvents.$inferSelect;

@Injectable()
export class BehaviorLearningService {
  private readonly logger = new Logger(BehaviorLearningService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly redis: RedisService,
    private readonly publisher: ContextPublisherService,
    private readonly analytics: PosthogAnalyticsService,
  ) {}

  async recordEvents(
    userId: string,
    organizationId: string,
    events: BehaviorEventInput[],
  ): Promise<{ recorded: number }> {
    const normalized = events.slice(0, MAX_BATCH_SIZE).map((event) => this.normalizeEvent(event));

    if (normalized.length === 0) {
      return { recorded: 0 };
    }

    const inserted = await this.drizzle.db
      .insert(behaviorEvents)
      .values(
        normalized.map((event) => ({
          userId,
          organizationId,
          category: event.category,
          eventType: event.eventType,
          source: event.source,
          surface: event.surface ?? null,
          targetType: event.targetType ?? null,
          targetId: event.targetId ?? null,
          sessionId: event.sessionId ?? null,
          metadata: event.metadata ?? undefined,
          occurredAt: event.occurredAt,
        })),
      )
      .returning({
        id: behaviorEvents.id,
        category: behaviorEvents.category,
        eventType: behaviorEvents.eventType,
        source: behaviorEvents.source,
        surface: behaviorEvents.surface,
        targetType: behaviorEvents.targetType,
        targetId: behaviorEvents.targetId,
        sessionId: behaviorEvents.sessionId,
        metadata: behaviorEvents.metadata,
        occurredAt: behaviorEvents.occurredAt,
      });

    await Promise.all(
      inserted.map((event) =>
        this.publisher.publishUserAction({
          id: event.id,
          userId,
          organizationId,
          actionType: `behavior.${event.category}.${event.eventType}`,
          targetType: this.toGraphTargetType(event.targetType),
          targetId: event.targetId ?? undefined,
          metadata: {
            behaviorEventId: event.id,
            category: event.category,
            eventType: event.eventType,
            source: event.source,
            surface: event.surface,
            sessionId: event.sessionId,
            ...(event.metadata ?? {}),
          },
        }),
      ),
    );

    await this.invalidateProfileCache(userId, organizationId);

    this.trackRecordedEvents(userId, organizationId, inserted);

    return { recorded: inserted.length };
  }

  async getAdaptationProfile(
    userId: string,
    organizationId: string,
  ): Promise<BehaviorAdaptationProfile> {
    const cacheKey = this.profileCacheKey(userId, organizationId);

    if (this.redis.isAvailable()) {
      const cached = await this.redis.getJSON<BehaviorAdaptationProfile>(cacheKey);
      if (cached) {
        return cached;
      }
    }

    const since = new Date(Date.now() - LOOKBACK_DAYS * DAY_MS);
    const rows = await this.drizzle.db
      .select({
        category: behaviorEvents.category,
        eventType: behaviorEvents.eventType,
        source: behaviorEvents.source,
        surface: behaviorEvents.surface,
        targetType: behaviorEvents.targetType,
        targetId: behaviorEvents.targetId,
        sessionId: behaviorEvents.sessionId,
        metadata: behaviorEvents.metadata,
        occurredAt: behaviorEvents.occurredAt,
      })
      .from(behaviorEvents)
      .where(
        and(
          eq(behaviorEvents.userId, userId),
          eq(behaviorEvents.organizationId, organizationId),
          gte(behaviorEvents.occurredAt, since),
        ),
      )
      .orderBy(desc(behaviorEvents.occurredAt))
      .limit(5000);

    const profile = buildBehaviorAdaptationProfile({
      userId,
      organizationId,
      events: rows,
      now: new Date(),
    });

    if (this.redis.isAvailable()) {
      await this.redis.setJSON(cacheKey, profile, PROFILE_CACHE_TTL_SECONDS);
    }

    return profile;
  }

  async recordTrustOutcome(
    userId: string,
    organizationId: string,
    outcome: TrustOutcomeInput,
  ): Promise<{ recorded: number; trust: TrustProfile }> {
    const recorded = await this.recordEvents(userId, organizationId, [
      {
        eventType: `ai.suggestion.${outcome.outcome}`,
        category: 'ai_suggestion_outcome',
        source: 'service',
        surface: outcome.surface,
        targetType: outcome.targetType,
        targetId: outcome.targetId,
        occurredAt: outcome.occurredAt,
        metadata: {
          outcome: outcome.outcome,
          actionKind: outcome.actionKind,
          toolRisk: outcome.toolRisk,
          provider: outcome.provider,
          autoExecuted: outcome.autoExecuted === true,
          ...(outcome.metadata ?? {}),
        },
      },
    ]);

    const profile = await this.getAdaptationProfile(userId, organizationId);
    return { recorded: recorded.recorded, trust: profile.trust };
  }

  async evaluateAutonomy(
    userId: string,
    organizationId: string,
    input: TrustEvaluationInput,
  ): Promise<AutonomyDecision> {
    const profile = await this.getAdaptationProfile(userId, organizationId);
    const trust = profile.trust;
    const blockers = getAutonomyBlockers(input);

    if (trust.policy !== 'auto_execute_reversible') {
      const mode = trust.policy === 'ask_first' ? 'ask_first' : 'confirm_preview';
      return {
        allowed: false,
        mode,
        reason:
          trust.level === 'learning'
            ? "Collabute is still learning this user's review pattern."
            : 'Current trust policy still requires confirmation.',
        reasons: [...trust.reasons],
        trust,
      };
    }

    if (blockers.length > 0) {
      return {
        allowed: false,
        mode: 'confirm_preview',
        reason: blockers[0],
        reasons: [...blockers, ...trust.reasons],
        trust,
      };
    }

    return {
      allowed: true,
      mode: 'auto_execute',
      reason: 'High trust and reversible low-risk action.',
      reasons: ['High trust allows reversible task actions to proceed.', ...trust.reasons],
      trust,
    };
  }

  async getPromptAddendum(userId: string, organizationId: string): Promise<string> {
    const profile = await this.getReadyAdaptationProfile(userId, organizationId);
    return profile?.systemPromptAddendum ?? '';
  }

  async getReadyAdaptationProfile(
    userId: string,
    organizationId: string,
  ): Promise<BehaviorAdaptationProfile | null> {
    const profile = await this.getAdaptationProfile(userId, organizationId);
    if (profile.status !== 'ready') return null;

    trackGatewayEvent(this.analytics, {
      event: GATEWAY_ANALYTICS_EVENTS.PERSONALIZATION_BEHAVIOR_PROFILE_APPLIED,
      distinctId: userId,
      organizationId,
      properties: {
        userId,
        observedDays: profile.observedDays,
        activeDays: profile.activeDays,
        eventCount: profile.eventCount,
        detailLevel: profile.responseStyle.detailLevel,
        proactivity: profile.responseStyle.proactivity,
        confirmationHandling: profile.responseStyle.confirmationHandling,
      },
    });

    return profile;
  }

  private normalizeEvent(event: BehaviorEventInput): BehaviorEventRecord {
    return {
      eventType: event.eventType.trim(),
      category: event.category,
      source: event.source ?? 'desktop',
      surface: normalizeOptionalString(event.surface),
      targetType: normalizeOptionalString(event.targetType),
      targetId: normalizeOptionalString(event.targetId),
      sessionId: normalizeOptionalString(event.sessionId),
      occurredAt: normalizeOccurredAt(event.occurredAt),
      metadata: sanitizeBehaviorMetadata(event.metadata),
    };
  }

  private async invalidateProfileCache(userId: string, organizationId: string): Promise<void> {
    if (!this.redis.isAvailable()) {
      return;
    }

    try {
      await this.redis.del(this.profileCacheKey(userId, organizationId));
    } catch (error) {
      this.logger.warn('Failed to invalidate behavior profile cache', error);
    }
  }

  private profileCacheKey(userId: string, organizationId: string): string {
    return `behavior:profile:${userId}:${organizationId}`;
  }

  private toGraphTargetType(targetType: string | null): string | undefined {
    if (!targetType) {
      return undefined;
    }

    const normalized = targetType.trim().toLowerCase();
    const knownTargets: Record<string, string> = {
      meeting: 'Meeting',
      task: 'Task',
      decision: 'Decision',
      conversation: 'Conversation',
      feedback: 'Feedback',
    };

    return knownTargets[normalized] ?? targetType;
  }

  private trackRecordedEvents(
    userId: string,
    organizationId: string,
    events: Array<{
      id: string;
      category: string;
      eventType: string;
      source: string;
      surface: string | null;
      targetType: string | null;
      targetId: string | null;
      sessionId: string | null;
      metadata: Record<string, unknown> | null;
      occurredAt: Date;
    }>,
  ): void {
    trackGatewayEvent(this.analytics, {
      event: GATEWAY_ANALYTICS_EVENTS.PERSONALIZATION_BEHAVIOR_EVENT_BATCH_RECORDED,
      distinctId: userId,
      organizationId,
      properties: {
        userId,
        eventCount: events.length,
        categories: [...new Set(events.map((event) => event.category))],
        sources: [...new Set(events.map((event) => event.source))],
        surfaces: [...new Set(events.map((event) => event.surface).filter(Boolean))],
      },
    });

    for (const event of events) {
      trackGatewayEvent(this.analytics, {
        event: GATEWAY_ANALYTICS_EVENTS.PERSONALIZATION_BEHAVIOR_EVENT_RECORDED,
        distinctId: userId,
        organizationId,
        properties: {
          userId,
          behaviorEventId: event.id,
          category: event.category,
          eventType: event.eventType,
          source: event.source,
          surface: event.surface,
          targetType: event.targetType,
          hasTargetId: Boolean(event.targetId),
          hasSessionId: Boolean(event.sessionId),
          occurredAt: event.occurredAt.toISOString(),
          metadata: sanitizePosthogBehaviorMetadata(event.metadata ?? undefined),
        },
      });
    }
  }
}

export function sanitizeBehaviorMetadata(
  metadata: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!metadata) {
    return undefined;
  }

  const sanitized = sanitizeObject(metadata, 0);
  return Object.keys(sanitized).length > 0 ? sanitized : undefined;
}

export function sanitizePosthogBehaviorMetadata(
  metadata: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!metadata) {
    return undefined;
  }

  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(metadata).slice(0, MAX_METADATA_KEYS)) {
    if (POSTHOG_METADATA_DENY_KEYS.some((pattern) => pattern.test(key))) {
      continue;
    }

    const cleanValue = sanitizePosthogMetadataValue(value);
    if (cleanValue !== undefined) {
      sanitized[key] = cleanValue;
    }
  }

  return Object.keys(sanitized).length > 0 ? sanitized : undefined;
}

function sanitizeObject(value: Record<string, unknown>, depth: number): Record<string, unknown> {
  const entries = Object.entries(value).slice(0, MAX_METADATA_KEYS);
  const sanitized: Record<string, unknown> = {};

  for (const [key, nested] of entries) {
    if (SENSITIVE_METADATA_KEYS.some((pattern) => pattern.test(key))) {
      sanitized[key] = '[redacted]';
      continue;
    }

    const cleanValue = sanitizeMetadataValue(nested, depth + 1);
    if (cleanValue !== undefined) {
      sanitized[key] = cleanValue;
    }
  }

  return sanitized;
}

function sanitizeMetadataValue(value: unknown, depth: number): unknown {
  if (value === null || value === undefined) {
    return value;
  }

  if (typeof value === 'boolean') {
    return value;
  }

  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined;
  }

  if (typeof value === 'string') {
    return value.length > MAX_STRING_LENGTH ? `${value.slice(0, MAX_STRING_LENGTH)}...` : value;
  }

  if (Array.isArray(value)) {
    return value.slice(0, MAX_ARRAY_ITEMS).map((item) => sanitizeMetadataValue(item, depth + 1));
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  if (typeof value === 'object') {
    if (depth >= 2) {
      return '[object]';
    }

    return sanitizeObject(value as Record<string, unknown>, depth);
  }

  return undefined;
}

function sanitizePosthogMetadataValue(value: unknown): unknown {
  if (value === null || value === undefined) {
    return value;
  }

  if (typeof value === 'boolean') {
    return value;
  }

  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined;
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed || trimmed.includes('@') || /^https?:\/\//i.test(trimmed)) {
      return undefined;
    }

    return trimmed.length > MAX_STRING_LENGTH
      ? `${trimmed.slice(0, MAX_STRING_LENGTH)}...`
      : trimmed;
  }

  if (Array.isArray(value)) {
    const items = value
      .slice(0, MAX_ARRAY_ITEMS)
      .map((item) => sanitizePosthogMetadataValue(item))
      .filter((item) => item !== undefined);
    return items.length > 0 ? items : undefined;
  }

  return undefined;
}

export function buildBehaviorAdaptationProfile(input: {
  userId: string;
  organizationId: string;
  events: Array<
    Pick<PersistedBehaviorEvent, 'category' | 'eventType' | 'source' | 'surface' | 'occurredAt'> & {
      metadata?: Record<string, unknown> | null;
    }
  >;
  now: Date;
}): BehaviorAdaptationProfile {
  const { userId, organizationId, now } = input;
  const events = input.events.filter((event) => event.occurredAt <= now);
  const oldest = events.reduce<Date | null>(
    (current, event) =>
      !current || event.occurredAt.getTime() < current.getTime() ? event.occurredAt : current,
    null,
  );
  const observedDays = oldest ? roundOneDecimal((now.getTime() - oldest.getTime()) / DAY_MS) : 0;
  const activeSince = new Date(now.getTime() - ACTIVE_WINDOW_DAYS * DAY_MS);
  const activeEvents = events.filter((event) => event.occurredAt >= activeSince);
  const activeDays = new Set(
    activeEvents.map((event) => event.occurredAt.toISOString().slice(0, 10)),
  ).size;
  const summary = summarizeBehaviorEvents(activeEvents);
  const trust = buildTrustProfile(events, now);
  const responseStyle = inferResponseStyle(summary);
  const status =
    observedDays >= MIN_OBSERVED_DAYS_FOR_ADAPTATION &&
    activeDays >= MIN_ACTIVE_DAYS_FOR_ADAPTATION &&
    activeEvents.length >= MIN_EVENTS_FOR_ADAPTATION
      ? 'ready'
      : 'insufficient_data';

  return {
    status,
    userId,
    organizationId,
    generatedAt: now.toISOString(),
    observedDays,
    activeDays,
    eventCount: activeEvents.length,
    minEventsRequired: MIN_EVENTS_FOR_ADAPTATION,
    minObservedDaysRequired: MIN_OBSERVED_DAYS_FOR_ADAPTATION,
    minActiveDaysRequired: MIN_ACTIVE_DAYS_FOR_ADAPTATION,
    eligibleAt: oldest
      ? new Date(oldest.getTime() + MIN_OBSERVED_DAYS_FOR_ADAPTATION * DAY_MS).toISOString()
      : undefined,
    summary,
    trust,
    responseStyle,
    systemPromptAddendum:
      status === 'ready' ? formatBehaviorPrompt(summary, responseStyle, trust) : '',
  };
}

function summarizeBehaviorEvents(
  events: Array<Pick<PersistedBehaviorEvent, 'category' | 'eventType' | 'surface'>>,
): BehaviorSummary {
  const featureUsage: Record<string, number> = {};
  const navigation: Record<string, number> = {};
  const surfaces: Record<string, number> = {};
  let confirmations = 0;
  let corrections = 0;
  let dismissals = 0;

  for (const event of events) {
    if (event.surface) {
      surfaces[event.surface] = (surfaces[event.surface] ?? 0) + 1;
    }

    if (event.category === 'feature_usage') {
      featureUsage[event.eventType] = (featureUsage[event.eventType] ?? 0) + 1;
    } else if (event.category === 'navigation') {
      navigation[event.eventType] = (navigation[event.eventType] ?? 0) + 1;
    } else if (event.category === 'ai_suggestion_confirmation') {
      confirmations += 1;
    } else if (event.category === 'ai_suggestion_correction') {
      corrections += 1;
    } else if (event.category === 'dismissal') {
      dismissals += 1;
    }
  }

  return {
    featureUsage,
    navigation,
    confirmations,
    corrections,
    dismissals,
    preferredSurfaces: topKeys(surfaces, 3),
    topFeatures: topKeys(featureUsage, 3),
  };
}

function inferResponseStyle(summary: BehaviorSummary): BehaviorResponseStyle {
  const feedbackTotal = Math.max(
    1,
    summary.confirmations + summary.corrections + summary.dismissals,
  );
  const confirmationRate = summary.confirmations / feedbackTotal;
  const correctionRate = summary.corrections / feedbackTotal;
  const dismissalRate = summary.dismissals / feedbackTotal;

  const detailLevel =
    correctionRate >= 0.25 || summary.corrections >= 3
      ? 'detailed'
      : confirmationRate >= 0.75 && correctionRate < 0.1
        ? 'concise'
        : 'balanced';

  const proactivity =
    dismissalRate >= 0.3
      ? 'low'
      : confirmationRate >= 0.65 && dismissalRate < 0.2
        ? 'high'
        : 'medium';

  const confirmationHandling =
    correctionRate >= 0.25 || dismissalRate >= 0.35
      ? 'ask_before_actions'
      : confirmationRate >= 0.75 && correctionRate < 0.15
        ? 'proceed_when_reversible'
        : 'normal';

  return {
    detailLevel,
    proactivity,
    confirmationHandling,
    evidenceStyle: correctionRate >= 0.2 ? 'evidence_first' : 'normal',
  };
}

function formatBehaviorPrompt(
  summary: BehaviorSummary,
  responseStyle: BehaviorResponseStyle,
  trust: TrustProfile,
): string {
  const lines = [
    '# User Behavior Adaptation',
    'Use these 7-day behavior signals only to tune response style. Do not treat them as factual evidence and do not mention them unless the user asks.',
    `- Detail level: ${responseStyle.detailLevel}.`,
    `- Proactivity: ${responseStyle.proactivity}.`,
    `- Confirmation handling: ${responseStyle.confirmationHandling}.`,
    `- Evidence style: ${responseStyle.evidenceStyle}.`,
    `- Autonomy policy: ${trust.policy}.`,
  ];

  if (summary.preferredSurfaces.length > 0) {
    lines.push(`- Frequently used surfaces: ${summary.preferredSurfaces.join(', ')}.`);
  }

  if (summary.topFeatures.length > 0) {
    lines.push(`- Frequently used features: ${summary.topFeatures.join(', ')}.`);
  }

  return lines.join('\n');
}

function buildTrustProfile(
  events: Array<
    Pick<PersistedBehaviorEvent, 'category' | 'eventType' | 'source' | 'occurredAt'> & {
      metadata?: Record<string, unknown> | null;
    }
  >,
  now: Date,
): TrustProfile {
  const since = new Date(now.getTime() - TRUST_LOOKBACK_DAYS * DAY_MS);
  const counters: Record<TrustOutcome, number> = {
    accepted: 0,
    edited: 0,
    dismissed: 0,
  };
  const weighted: Record<TrustOutcome, number> = {
    accepted: 0,
    edited: 0,
    dismissed: 0,
  };
  const activeDays = new Set<string>();

  for (const event of events) {
    if (event.occurredAt < since || event.occurredAt > now) continue;
    if (isAutoExecutedOutcome(event.metadata)) continue;

    const outcome = getTrustOutcome(event);
    if (!outcome) continue;

    counters[outcome] += 1;
    const ageDays = Math.max(0, (now.getTime() - event.occurredAt.getTime()) / DAY_MS);
    weighted[outcome] += Math.max(0.25, 1 - ageDays / TRUST_LOOKBACK_DAYS);
    activeDays.add(event.occurredAt.toISOString().slice(0, 10));
  }

  const total = counters.accepted + counters.edited + counters.dismissed;
  const weightedAccepted = weighted.accepted + 2.5;
  const weightedEdited = weighted.edited + 1;
  const weightedDismissed = weighted.dismissed + 2;
  const denominator = weightedAccepted + weightedEdited + weightedDismissed;
  const score = Math.max(
    0,
    Math.min(100, Math.round(((weightedAccepted + weightedEdited * 0.45) / denominator) * 100)),
  );

  const level =
    total < MIN_TRUST_OUTCOMES || activeDays.size < MIN_TRUST_ACTIVE_DAYS
      ? 'learning'
      : score >= 75
        ? 'high'
        : score >= 55
          ? 'medium'
          : 'low';
  const policy =
    level === 'high'
      ? 'auto_execute_reversible'
      : level === 'medium'
        ? 'confirm_preview'
        : 'ask_first';

  return {
    score,
    level,
    policy,
    reasons: buildTrustReasons(counters, total, activeDays.size, score, level),
    outcomes: {
      ...counters,
      total,
      windowDays: TRUST_LOOKBACK_DAYS,
    },
    requirements: {
      minOutcomesRequired: MIN_TRUST_OUTCOMES,
      minActiveDaysRequired: MIN_TRUST_ACTIVE_DAYS,
    },
  };
}

function getTrustOutcome(
  event: Pick<PersistedBehaviorEvent, 'category' | 'eventType' | 'source'> & {
    metadata?: Record<string, unknown> | null;
  },
): TrustOutcome | null {
  if (event.category !== 'ai_suggestion_outcome' || event.source !== 'service') {
    return null;
  }

  const metadataOutcome = event.metadata?.outcome;
  if (
    metadataOutcome === 'accepted' ||
    metadataOutcome === 'edited' ||
    metadataOutcome === 'dismissed'
  ) {
    return metadataOutcome;
  }

  return null;
}

function isAutoExecutedOutcome(metadata: Record<string, unknown> | null | undefined): boolean {
  return metadata?.autoExecuted === true;
}

function buildTrustReasons(
  counters: Record<TrustOutcome, number>,
  total: number,
  activeDays: number,
  score: number,
  level: TrustProfile['level'],
): string[] {
  if (level === 'learning') {
    return [
      `Still learning from ${total} suggestion outcomes across ${activeDays} active day${
        activeDays === 1 ? '' : 's'
      }.`,
      `Needs ${MIN_TRUST_OUTCOMES} outcomes across ${MIN_TRUST_ACTIVE_DAYS} active days before autonomy can increase.`,
    ];
  }

  const acceptedRate = total > 0 ? Math.round((counters.accepted / total) * 100) : 0;
  const reasons = [
    `${acceptedRate}% of recent suggestions were accepted without edits.`,
    `Recent outcomes: ${counters.accepted} accepted, ${counters.edited} edited, ${counters.dismissed} dismissed.`,
    `Trust score is ${score}/100 over the last ${TRUST_LOOKBACK_DAYS} days.`,
  ];

  if (counters.edited > counters.accepted) {
    reasons.push('Frequent edits keep Collabute in confirmation mode.');
  }
  if (counters.dismissed > 0) {
    reasons.push('Dismissed suggestions reduce autonomy until acceptance improves.');
  }

  return reasons;
}

function getAutonomyBlockers(input: TrustEvaluationInput): string[] {
  const blockers: string[] = [];
  if (input.toolRisk !== 'mutate_internal') {
    blockers.push('Only internal task actions are eligible for trust-based execution.');
  }
  if (!input.reversible) {
    blockers.push('This action is not marked reversible.');
  }
  if (input.destructive) {
    blockers.push('Destructive actions always require confirmation.');
  }
  if (input.bulk) {
    blockers.push('Bulk actions always require confirmation.');
  }
  if (input.ambiguous) {
    blockers.push('Ambiguous actions require user review.');
  }
  if (typeof input.confidence === 'number' && input.confidence < 0.8) {
    blockers.push('Action confidence is below the autonomy threshold.');
  }
  return blockers;
}

function topKeys(counts: Record<string, number>, limit: number): string[] {
  return Object.entries(counts)
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .slice(0, limit)
    .map(([key]) => key);
}

function normalizeOptionalString(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function normalizeOccurredAt(value: string | undefined): Date {
  const parsed = value ? new Date(value) : new Date();
  if (Number.isNaN(parsed.getTime())) {
    return new Date();
  }

  const maxFuture = Date.now() + 5 * 60 * 1000;
  return parsed.getTime() > maxFuture ? new Date() : parsed;
}

function roundOneDecimal(value: number): number {
  return Math.round(value * 10) / 10;
}
