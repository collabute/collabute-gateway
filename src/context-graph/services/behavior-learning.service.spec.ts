import {
  BehaviorLearningService,
  buildBehaviorAdaptationProfile,
  sanitizeBehaviorMetadata,
  sanitizePosthogBehaviorMetadata,
} from './behavior-learning.service';
import type {
  BehaviorEventCategory,
  TrustOutcome,
} from '../interfaces/behavior-learning.interface';

function event(
  category: BehaviorEventCategory,
  eventType: string,
  occurredAt: string,
  surface = 'home',
) {
  return {
    category,
    eventType,
    source: 'desktop' as const,
    surface,
    occurredAt: new Date(occurredAt),
  };
}

function trustEvent(
  outcome: TrustOutcome,
  occurredAt: string,
  metadata: Record<string, unknown> = {},
): {
  category: BehaviorEventCategory;
  eventType: string;
  source: 'service';
  surface: string | null;
  occurredAt: Date;
  metadata: Record<string, unknown>;
} {
  return {
    category: 'ai_suggestion_outcome',
    eventType: `ai.suggestion.${outcome}`,
    source: 'service',
    surface: 'task_ai',
    occurredAt: new Date(occurredAt),
    metadata: {
      outcome,
      actionKind: 'create_task',
      toolRisk: 'mutate_internal',
      provider: 'collabute',
      ...metadata,
    },
  };
}

describe('behavior learning profile', () => {
  it('does not inject adaptation before seven observed days', () => {
    const profile = buildBehaviorAdaptationProfile({
      userId: 'user-1',
      organizationId: 'org-1',
      now: new Date('2026-05-16T12:00:00.000Z'),
      events: [
        event('feature_usage', 'chat.opened', '2026-05-14T12:00:00.000Z'),
        event('ai_suggestion_confirmation', 'task.confirmed', '2026-05-15T12:00:00.000Z'),
      ],
    });

    expect(profile.status).toBe('insufficient_data');
    expect(profile.trust.level).toBe('learning');
    expect(profile.trust.policy).toBe('ask_first');
    expect(profile.systemPromptAddendum).toBe('');
    expect(profile.eligibleAt).toBe('2026-05-21T12:00:00.000Z');
  });

  it('builds a style-only prompt from the most recent seven days after eligibility', () => {
    const now = new Date('2026-05-16T12:00:00.000Z');
    const events = [
      event('feature_usage', 'chat.opened', '2026-05-09T12:00:00.000Z'),
      event('feature_usage', 'chat.opened', '2026-05-10T10:00:00.000Z'),
      event('feature_usage', 'meeting.opened', '2026-05-11T10:05:00.000Z', 'meetings'),
      event('navigation', 'tasks.viewed', '2026-05-12T10:10:00.000Z', 'tasks'),
      event('ai_suggestion_correction', 'task.title.edited', '2026-05-13T10:15:00.000Z'),
      event('ai_suggestion_correction', 'task.description.edited', '2026-05-14T10:20:00.000Z'),
      event('ai_suggestion_correction', 'task.priority.edited', '2026-05-15T10:25:00.000Z'),
      event('feature_usage', 'chat.opened', '2026-05-15T10:00:00.000Z'),
      event('feature_usage', 'meeting.opened', '2026-05-15T10:05:00.000Z', 'meetings'),
      event('ai_suggestion_confirmation', 'task.confirmed', '2026-05-15T10:30:00.000Z'),
      event('dismissal', 'suggestion.dismissed', '2026-05-15T10:35:00.000Z'),
      event('feature_usage', 'search.opened', '2026-05-15T10:40:00.000Z', 'search'),
      event('navigation', 'meetings.viewed', '2026-05-15T10:45:00.000Z', 'meetings'),
    ];

    const profile = buildBehaviorAdaptationProfile({
      userId: 'user-1',
      organizationId: 'org-1',
      now,
      events,
    });

    expect(profile.status).toBe('ready');
    expect(profile.activeDays).toBe(7);
    expect(profile.minActiveDaysRequired).toBe(7);
    expect(profile.responseStyle.detailLevel).toBe('detailed');
    expect(profile.responseStyle.confirmationHandling).toBe('ask_before_actions');
    expect(profile.responseStyle.evidenceStyle).toBe('evidence_first');
    expect(profile.systemPromptAddendum).toContain('Autonomy policy: ask_first.');
    expect(profile.summary.topFeatures).toContain('chat.opened');
    expect(profile.systemPromptAddendum).toContain('Use these 7-day behavior signals only');
  });

  it('keeps users in learning until enough canonical outcomes are observed', () => {
    const profile = buildBehaviorAdaptationProfile({
      userId: 'user-1',
      organizationId: 'org-1',
      now: new Date('2026-05-16T12:00:00.000Z'),
      events: [
        trustEvent('accepted', '2026-05-15T10:00:00.000Z'),
        trustEvent('accepted', '2026-05-15T11:00:00.000Z'),
        trustEvent('edited', '2026-05-15T12:00:00.000Z'),
      ],
    });

    expect(profile.trust.level).toBe('learning');
    expect(profile.trust.policy).toBe('ask_first');
    expect(profile.trust.outcomes).toMatchObject({
      accepted: 2,
      edited: 1,
      dismissed: 0,
      total: 3,
    });
    expect(profile.trust.reasons[0]).toContain('Still learning');
  });

  it('promotes high trust to reversible auto-execution policy', () => {
    const profile = buildBehaviorAdaptationProfile({
      userId: 'user-1',
      organizationId: 'org-1',
      now: new Date('2026-05-16T12:00:00.000Z'),
      events: [
        trustEvent('accepted', '2026-05-15T10:00:00.000Z'),
        trustEvent('accepted', '2026-05-15T11:00:00.000Z'),
        trustEvent('accepted', '2026-05-15T12:00:00.000Z'),
        trustEvent('accepted', '2026-05-15T13:00:00.000Z'),
        trustEvent('accepted', '2026-05-16T09:00:00.000Z'),
        trustEvent('accepted', '2026-05-16T10:00:00.000Z'),
        trustEvent('accepted', '2026-05-16T11:00:00.000Z'),
      ],
    });

    expect(profile.trust.score).toBeGreaterThanOrEqual(75);
    expect(profile.trust.level).toBe('high');
    expect(profile.trust.policy).toBe('auto_execute_reversible');
  });

  it('does not let client telemetry categories affect trust scoring', () => {
    const profile = buildBehaviorAdaptationProfile({
      userId: 'user-1',
      organizationId: 'org-1',
      now: new Date('2026-05-16T12:00:00.000Z'),
      events: [
        event('ai_suggestion_confirmation', 'task.confirmed', '2026-05-15T10:00:00.000Z'),
        event('ai_suggestion_confirmation', 'task.confirmed', '2026-05-15T11:00:00.000Z'),
        event('ai_suggestion_correction', 'task.edited', '2026-05-15T12:00:00.000Z'),
        event('dismissal', 'suggestion.dismissed', '2026-05-15T13:00:00.000Z'),
        event('ai_suggestion_confirmation', 'task.confirmed', '2026-05-16T09:00:00.000Z'),
        event('ai_suggestion_confirmation', 'task.confirmed', '2026-05-16T10:00:00.000Z'),
      ],
    });

    expect(profile.trust.outcomes).toMatchObject({
      accepted: 0,
      edited: 0,
      dismissed: 0,
      total: 0,
    });
    expect(profile.trust.level).toBe('learning');
    expect(profile.trust.policy).toBe('ask_first');
  });

  it('ignores spoofed service outcomes unless they are canonical service events', () => {
    const spoofedClientOutcome = {
      category: 'ai_suggestion_outcome' as const,
      eventType: 'ai.suggestion.accepted',
      source: 'desktop' as const,
      surface: 'task_ai',
      occurredAt: new Date('2026-05-15T10:00:00.000Z'),
      metadata: { outcome: 'accepted' },
    };

    const profile = buildBehaviorAdaptationProfile({
      userId: 'user-1',
      organizationId: 'org-1',
      now: new Date('2026-05-16T12:00:00.000Z'),
      events: [
        spoofedClientOutcome,
        trustEvent('accepted', '2026-05-15T11:00:00.000Z'),
        trustEvent('edited', '2026-05-16T11:00:00.000Z'),
      ],
    });

    expect(profile.trust.outcomes).toMatchObject({
      accepted: 1,
      edited: 1,
      dismissed: 0,
      total: 2,
    });
  });

  it('uses edited and dismissed outcomes to keep trust in confirmation modes', () => {
    const medium = buildBehaviorAdaptationProfile({
      userId: 'user-1',
      organizationId: 'org-1',
      now: new Date('2026-05-16T12:00:00.000Z'),
      events: [
        trustEvent('accepted', '2026-05-15T10:00:00.000Z'),
        trustEvent('accepted', '2026-05-15T11:00:00.000Z'),
        trustEvent('accepted', '2026-05-15T12:00:00.000Z'),
        trustEvent('accepted', '2026-05-16T09:00:00.000Z'),
        trustEvent('edited', '2026-05-16T10:00:00.000Z'),
        trustEvent('edited', '2026-05-16T11:00:00.000Z'),
        trustEvent('dismissed', '2026-05-16T11:30:00.000Z'),
      ],
    });
    const low = buildBehaviorAdaptationProfile({
      userId: 'user-1',
      organizationId: 'org-1',
      now: new Date('2026-05-16T12:00:00.000Z'),
      events: [
        trustEvent('accepted', '2026-05-15T10:00:00.000Z'),
        trustEvent('edited', '2026-05-15T11:00:00.000Z'),
        trustEvent('dismissed', '2026-05-15T12:00:00.000Z'),
        trustEvent('dismissed', '2026-05-15T13:00:00.000Z'),
        trustEvent('dismissed', '2026-05-16T09:00:00.000Z'),
        trustEvent('dismissed', '2026-05-16T10:00:00.000Z'),
        trustEvent('dismissed', '2026-05-16T11:00:00.000Z'),
      ],
    });

    expect(medium.trust.level).toBe('medium');
    expect(medium.trust.policy).toBe('confirm_preview');
    expect(low.trust.level).toBe('low');
    expect(low.trust.policy).toBe('ask_first');
  });

  it('does not let auto-executed outcomes inflate the trust score', () => {
    const profile = buildBehaviorAdaptationProfile({
      userId: 'user-1',
      organizationId: 'org-1',
      now: new Date('2026-05-16T12:00:00.000Z'),
      events: [
        trustEvent('accepted', '2026-05-15T10:00:00.000Z', { autoExecuted: true }),
        trustEvent('accepted', '2026-05-15T11:00:00.000Z', { autoExecuted: true }),
        trustEvent('accepted', '2026-05-16T09:00:00.000Z', { autoExecuted: true }),
        trustEvent('dismissed', '2026-05-16T10:00:00.000Z'),
      ],
    });

    expect(profile.trust.level).toBe('learning');
    expect(profile.trust.outcomes).toMatchObject({
      accepted: 0,
      edited: 0,
      dismissed: 1,
      total: 1,
    });
  });

  it('enforces autonomy blockers even for high-trust profiles', async () => {
    const highTrustProfile = buildBehaviorAdaptationProfile({
      userId: 'user-1',
      organizationId: 'org-1',
      now: new Date('2026-05-16T12:00:00.000Z'),
      events: [
        trustEvent('accepted', '2026-05-15T10:00:00.000Z'),
        trustEvent('accepted', '2026-05-15T11:00:00.000Z'),
        trustEvent('accepted', '2026-05-15T12:00:00.000Z'),
        trustEvent('accepted', '2026-05-15T13:00:00.000Z'),
        trustEvent('accepted', '2026-05-16T09:00:00.000Z'),
        trustEvent('accepted', '2026-05-16T10:00:00.000Z'),
      ],
    });
    const service = Object.create(BehaviorLearningService.prototype) as BehaviorLearningService & {
      getAdaptationProfile: jest.Mock;
    };
    service.getAdaptationProfile = jest.fn().mockResolvedValue(highTrustProfile);

    await expect(
      service.evaluateAutonomy('user-1', 'org-1', {
        actionKind: 'task.create',
        surface: 'task_ai',
        toolRisk: 'mutate_internal',
        reversible: true,
        confidence: 0.95,
      }),
    ).resolves.toMatchObject({ allowed: true, mode: 'auto_execute' });

    await expect(
      service.evaluateAutonomy('user-1', 'org-1', {
        actionKind: 'slack.send',
        surface: 'meeting_chat',
        toolRisk: 'mutate_external',
        reversible: false,
        confidence: 0.95,
      }),
    ).resolves.toMatchObject({
      allowed: false,
      mode: 'confirm_preview',
      reason: 'Only internal task actions are eligible for trust-based execution.',
    });

    await expect(
      service.evaluateAutonomy('user-1', 'org-1', {
        actionKind: 'task.bulk_create',
        surface: 'task_ai',
        toolRisk: 'mutate_internal',
        reversible: true,
        bulk: true,
        confidence: 0.95,
      }),
    ).resolves.toMatchObject({
      allowed: false,
      mode: 'confirm_preview',
      reason: 'Bulk actions always require confirmation.',
    });
  });

  it('does not become ready from a same-day burst after elapsed eligibility', () => {
    const now = new Date('2026-05-16T12:00:00.000Z');
    const profile = buildBehaviorAdaptationProfile({
      userId: 'user-1',
      organizationId: 'org-1',
      now,
      events: [
        event('feature_usage', 'chat.opened', '2026-05-06T12:00:00.000Z'),
        event('feature_usage', 'chat.opened', '2026-05-15T10:00:00.000Z'),
        event('feature_usage', 'meeting.opened', '2026-05-15T10:05:00.000Z', 'meetings'),
        event('navigation', 'tasks.viewed', '2026-05-15T10:10:00.000Z', 'tasks'),
        event('ai_suggestion_correction', 'task.title.edited', '2026-05-15T10:15:00.000Z'),
        event('ai_suggestion_correction', 'task.description.edited', '2026-05-15T10:20:00.000Z'),
        event('ai_suggestion_correction', 'task.priority.edited', '2026-05-15T10:25:00.000Z'),
        event('ai_suggestion_confirmation', 'task.confirmed', '2026-05-15T10:30:00.000Z'),
        event('dismissal', 'suggestion.dismissed', '2026-05-15T10:35:00.000Z'),
        event('feature_usage', 'search.opened', '2026-05-15T10:40:00.000Z', 'search'),
        event('navigation', 'meetings.viewed', '2026-05-15T10:45:00.000Z', 'meetings'),
      ],
    });

    expect(profile.status).toBe('insufficient_data');
    expect(profile.activeDays).toBe(1);
    expect(profile.eventCount).toBe(10);
    expect(profile.systemPromptAddendum).toBe('');
  });

  it('redacts sensitive metadata and keeps shallow behavioral dimensions', () => {
    const metadata = sanitizeBehaviorMetadata({
      provider: 'linear',
      accessToken: 'secret',
      isBulkAction: true,
      promptText: 'create a task from this private prompt',
      bodyText: 'raw task body',
      description: 'private task description',
      note: 'private note',
      question: 'private question',
      answer: 'private answer',
      summary: 'private summary',
      comment: 'private comment',
      counts: { suggestions: 2 },
      labels: ['tasks', 'meetings'],
    });

    expect(metadata).toMatchObject({
      provider: 'linear',
      accessToken: '[redacted]',
      isBulkAction: true,
      promptText: '[redacted]',
      bodyText: '[redacted]',
      description: '[redacted]',
      note: '[redacted]',
      question: '[redacted]',
      answer: '[redacted]',
      summary: '[redacted]',
      comment: '[redacted]',
      counts: { suggestions: 2 },
      labels: ['tasks', 'meetings'],
    });
  });

  it('filters PostHog metadata to non-sensitive behavioral dimensions', () => {
    const metadata = sanitizePosthogBehaviorMetadata({
      provider: 'linear',
      suggestionId: 'sug_123',
      taskTitle: 'Sensitive task title',
      taskDescription: 'Sensitive task description',
      bodyText: 'Sensitive task body',
      note: 'Sensitive note',
      question: 'Sensitive question',
      answer: 'Sensitive answer',
      summary: 'Sensitive summary',
      comment: 'Sensitive comment',
      query: 'private query',
      url: 'https://example.com/private',
      isBulkAction: true,
      resultCount: 2,
      labels: ['tasks', 'meetings'],
    });

    expect(metadata).toEqual({
      provider: 'linear',
      isBulkAction: true,
      resultCount: 2,
      labels: ['tasks', 'meetings'],
    });
  });
});
