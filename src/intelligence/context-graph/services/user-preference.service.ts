import { Injectable, Logger } from '@nestjs/common';
import { PosthogAnalyticsService } from '@/intelligence/ai/posthog-analytics.service';
import {
  GATEWAY_ANALYTICS_EVENTS,
  buildPreferenceAnalyticsSignature,
  hasMeaningfulPreferences,
  trackGatewayEvent,
} from '@/intelligence/analytics/collabute-analytics';
import { and, eq, isNotNull, sql } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import { contextSuggestionOutcomes } from '@/database/schema/context-memory';
import { RedisService } from '@/core/redis/redis.service';
import type { UserPreferenceData } from '../interfaces/user-preference.interface';

const PREFERENCE_CACHE_TTL = 60;
const MIN_VOLUME_FOR_SUPPRESSION = 5;
const SUPPRESSION_THRESHOLD = 0.15;
const BOOST_THRESHOLD = 0.85;
const PREFERENCE_ANALYTICS_TTL = 30 * 24 * 60 * 60;

@Injectable()
export class UserPreferenceService {
  private readonly logger = new Logger(UserPreferenceService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly redis: RedisService,
    private readonly analytics: PosthogAnalyticsService,
  ) {}

  async getPreferences(userId: string, organizationId: string): Promise<UserPreferenceData | null> {
    const cacheKey = `mem:user_pref:${userId}:${organizationId}`;

    if (this.redis.isAvailable()) {
      const cached = await this.redis.getJSON<UserPreferenceData>(cacheKey);
      if (cached) return cached;
    }

    try {
      const outcomes = await this.drizzle.db
        .select({
          ruleId: sql<string>`${contextSuggestionOutcomes.ruleId}`,
          action: contextSuggestionOutcomes.action,
          count: sql<number>`count(*)::int`,
        })
        .from(contextSuggestionOutcomes)
        .where(
          and(
            eq(contextSuggestionOutcomes.userId, userId),
            eq(contextSuggestionOutcomes.organizationId, organizationId),
            isNotNull(contextSuggestionOutcomes.ruleId),
          ),
        )
        .groupBy(contextSuggestionOutcomes.ruleId, contextSuggestionOutcomes.action);

      if (outcomes.length === 0) return null;

      const preferences = this.computeRates(outcomes);

      if (this.redis.isAvailable()) {
        void this.redis.setJSON(cacheKey, preferences, PREFERENCE_CACHE_TTL);
      }

      await this.captureBehaviorLearned(userId, organizationId, preferences);

      return preferences;
    } catch (error) {
      this.logger.error(`Failed to get preferences for user ${userId}`, error);
      return null;
    }
  }

  private computeRates(
    outcomes: { ruleId: string; action: string; count: number }[],
  ): UserPreferenceData {
    const sendCountByRule: Record<string, number> = {};
    const skipCountByRule: Record<string, number> = {};

    let totalSends = 0;
    let totalSkips = 0;

    for (const { ruleId, action, count } of outcomes) {
      if (action === 'sent' || action === 'approved') {
        sendCountByRule[ruleId] = (sendCountByRule[ruleId] ?? 0) + count;
        totalSends += count;
      } else if (action === 'skipped' || action === 'rejected') {
        skipCountByRule[ruleId] = (skipCountByRule[ruleId] ?? 0) + count;
        totalSkips += count;
      }
    }

    const acceptanceRateByRule: Record<string, number> = {};
    const suppressedRules: string[] = [];
    const boostedRules: string[] = [];

    const allRuleIds = new Set([...Object.keys(sendCountByRule), ...Object.keys(skipCountByRule)]);

    for (const ruleId of allRuleIds) {
      const sends = sendCountByRule[ruleId] ?? 0;
      const skips = skipCountByRule[ruleId] ?? 0;
      const volume = sends + skips;

      if (volume === 0) continue;

      const rate = sends / volume;
      acceptanceRateByRule[ruleId] = rate;

      if (volume >= MIN_VOLUME_FOR_SUPPRESSION) {
        if (rate < SUPPRESSION_THRESHOLD) suppressedRules.push(ruleId);
        if (rate > BOOST_THRESHOLD) boostedRules.push(ruleId);
      }
    }

    return {
      acceptanceRateByRule,
      skipCountByRule,
      sendCountByRule,
      totalSkips,
      totalSends,
      suppressedRules,
      boostedRules,
    };
  }

  private async captureBehaviorLearned(
    userId: string,
    organizationId: string,
    preferences: UserPreferenceData,
  ): Promise<void> {
    if (!hasMeaningfulPreferences(preferences)) {
      return;
    }

    const signature = buildPreferenceAnalyticsSignature(preferences);
    const signatureKey = `analytics:preferences:${userId}:${organizationId}`;

    if (this.redis.isAvailable()) {
      try {
        const previousSignature = await this.redis.get(signatureKey);
        if (previousSignature === signature) {
          return;
        }

        await this.redis.set(signatureKey, signature, PREFERENCE_ANALYTICS_TTL);
      } catch (error) {
        this.logger.warn('Failed to read/write preference analytics signature', error);
      }
    }

    trackGatewayEvent(this.analytics, {
      event: GATEWAY_ANALYTICS_EVENTS.PERSONALIZATION_BEHAVIOR_LEARNED,
      distinctId: userId,
      organizationId,
      properties: {
        userId,
        learnedRulesCount: Object.keys(preferences.acceptanceRateByRule).length,
        suppressedRulesCount: preferences.suppressedRules.length,
        boostedRulesCount: preferences.boostedRules.length,
        totalSends: preferences.totalSends,
        totalSkips: preferences.totalSkips,
      },
    });
  }
}
