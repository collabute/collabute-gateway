import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { and, asc, desc, eq, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { OpenRouterService, BRIEFING_MODEL } from '@/intelligence/ai';
import {
  getBriefingProfileConfig,
  resolveBriefingProfile,
  type BriefingProfile,
} from '@/core/common/briefing-profiles';
import { DrizzleService } from '@/database/drizzle.service';
import {
  externalTasks,
  member,
  morningBriefings,
  organizationSettings,
  users,
} from '@/database/schema';
import { createId } from '@/database/schema/utils';
import { GraphDbService } from '@/intelligence/context-graph/graph-db.service';
import { DecisionTrackerService } from './decision-tracker.service';
import { TopicIntelligenceService } from './topic-intelligence.service';
import type {
  MorningBriefingAction,
  MorningBriefingPendingDecision,
  MorningBriefingSource,
  DailyBriefingResponse,
} from '../insight-engine.types';

const MAX_ACTIONS = 3;
const FULL_BRIEFING_TTL_MS = 24 * 60 * 60 * 1000;
const DEGRADED_BRIEFING_TTL_MS = 5 * 60 * 1000;
const SCHEDULER_LOCK_KEY = 'collabute:morning-briefing-scheduler';
const DEFAULT_MORNING_WINDOW_START_MINUTE = 7 * 60;
const DEFAULT_MORNING_WINDOW_END_MINUTE = 9 * 60 + 30;
const BACKLOG_STALE_AFTER_DAYS = 30;
const MAX_BACKLOG_RISK_ACTIONS = 2;
const BRIEFING_SIGNAL_VERSION = 'backlog-risk-v3';

const BRIEFING_ACTION_SCHEMA = z.object({
  id: z.string(),
  title: z.string().min(4).max(120),
  reason: z.string().min(8).max(280),
  ctaLabel: z.string().min(2).max(40),
  chatPrompt: z.string().min(8).max(500).optional(),
  confidence: z.number().min(0).max(1).optional(),
});

const BENTO_ACTION_SCHEMA = z.object({
  id: z.string(),
  title: z.string().min(4).max(60),
  reason: z.string().min(8).max(200),
  ctaLabel: z.string().min(2).max(20),
  chatPrompt: z.string().min(8).max(500).optional(),
  confidence: z.number().min(0).max(1).optional(),
});

function getBriefingSchema(uiLayout?: string) {
  const actionSchema = uiLayout === 'bento-grid' ? BENTO_ACTION_SCHEMA : BRIEFING_ACTION_SCHEMA;
  return z.object({
    actions: z.array(actionSchema).max(MAX_ACTIONS),
  });
}

const GeneratedBriefingActionSchema = BRIEFING_ACTION_SCHEMA;

const BENTO_FORMAT_INSTRUCTION = `
[UI FORMAT — BENTO GRID]
The client renders these actions as compact cards in a 3-column bento grid.
Each card has ~14px padding and 12px body text. Space is extremely limited.

Constraints:
- title: max 60 chars, fit on one line in a ~200px-wide card. Be specific and actionable.
- reason: max 200 chars, fit in ~3 lines at 12px font. Use plain text only.
- ctaLabel: max 20 chars, single verb + noun (e.g. "Prepare Notes", "View Tasks").

Formatting by source type:
- meeting/calendar: "Day · Time · Location" (e.g. "Today · 3:00 PM · Conference Room B")
- task: use "·" between short facts (e.g. "Sprint ends Friday · 2 unassigned · Design blocked")
- decision/topic: use periods between bullet points (e.g. "Ship v2.1 by June 3. API deprecation confirmed.")
- slack: short quote/summary, not full message
- integration: period-separated command descriptions
- blocker/follow-up: brief context about what needs follow-up

Anti-patterns to avoid:
- No markdown, headers, or nested lists
- No generic titles like "Update" or "Reminder"
- No CTAs longer than 2 words
- No duplicate titles across actions
`;

interface ActionCandidate extends MorningBriefingAction {
  score: number;
}

interface BlockerRecord {
  id: string;
  title: string;
  description: string;
  severity: string;
  sourceType: string | null;
  sourceId: string | null;
  sourceTitle: string | null;
  sourceUrl: string | null;
  detectedAt: string | null;
}

interface DecisionRequestRecord {
  id: string;
  title: string;
  question: string;
  requestedByName: string | null;
  sourceMeetingId: string | null;
  sourceMeetingTitle: string | null;
  sourceDecisionId: string | null;
  sourceDecisionTitle: string | null;
  requestedAt: string | null;
}

interface BacklogRiskTaskEvidence {
  id: string;
  externalKey: string;
  title: string;
  url: string;
}

interface BacklogRiskRow extends Record<string, unknown> {
  provider_type: string;
  project_id: string;
  project_name: string;
  open_count: number;
  no_due_count: number;
  unassigned_count: number;
  unassigned_no_due_count: number;
  stale_unattended_count: number;
  representative_tasks: BacklogRiskTaskEvidence[];
}

export interface MorningBriefingSchedulerResult {
  scanned: number;
  due: number;
  generated: number;
  cached: number;
  stale: number;
  skipped: number;
  failed: number;
}

type BriefingSchedulerResult = MorningBriefingSchedulerResult;

@Injectable()
export class MorningBriefingService {
  private readonly logger = new Logger(MorningBriefingService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly graphDb: GraphDbService,
    private readonly decisions: DecisionTrackerService,
    private readonly topics: TopicIntelligenceService,
    private readonly ai: OpenRouterService,
  ) {}

  async getMorningBriefing(input: {
    userId: string;
    organizationId: string;
    timezone?: string | null;
    uiLayout?: string;
  }): Promise<DailyBriefingResponse> {
    return this.getDailyBriefing({ ...input, profile: 'pm' });
  }

  async getDailyBriefing(input: {
    userId: string;
    organizationId: string;
    profile: BriefingProfile;
    timezone?: string | null;
    uiLayout?: string;
  }): Promise<DailyBriefingResponse> {
    const profileConfig = getBriefingProfileConfig(input.profile);
    const timezone = await this.resolveTimezone(input.organizationId, input.userId, input.timezone);
    const { localDate } = this.getLocalDateTime(timezone);
    const now = new Date();
    const sourceHash = await this.buildSourceHash(input.organizationId, localDate);

    const existing = await this.getCached(
      input.organizationId,
      input.userId,
      localDate,
      input.profile,
    );
    if (existing && existing.expiresAt > now && existing.sourceHash === sourceHash) {
      return {
        id: existing.id,
        profile: input.profile,
        profileLabel: profileConfig.label,
        title: profileConfig.title,
        localDate: existing.localDate,
        timezone: existing.timezone,
        generatedAt: existing.generatedAt.toISOString(),
        freshness: 'cached',
        actions: existing.actions,
        activeBlockerCount: existing.activeBlockerCount,
        pendingDecision: existing.pendingDecision ?? null,
      };
    }

    if (!this.graphDb.isAvailable()) {
      if (existing) {
        return this.toResponse(existing, 'stale');
      }
      return this.persistAndReturn({
        organizationId: input.organizationId,
        userId: input.userId,
        profile: input.profile,
        localDate,
        timezone,
        sourceHash,
        actions: [],
        activeBlockerCount: 0,
        pendingDecision: null,
      });
    }

    try {
      // Use allSettled so one failing sub-fetch does not discard the others.
      // A rejected sub-fetch degrades the briefing (partial data) rather than
      // wiping it; degraded results are cached with a short TTL so they
      // self-heal instead of poisoning the cache for the full 24h.
      const [blockersResult, pendingDecisionResult, candidatesResult] = await Promise.allSettled([
        this.getActiveBlockers(input.organizationId, input.profile),
        this.getPendingDecision(input.organizationId, input.userId, input.profile),
        this.buildCandidates(input.organizationId, input.userId, input.profile),
      ]);

      const degraded =
        blockersResult.status === 'rejected' ||
        pendingDecisionResult.status === 'rejected' ||
        candidatesResult.status === 'rejected';

      if (degraded) {
        const failure =
          (blockersResult.status === 'rejected' && blockersResult.reason) ||
          (pendingDecisionResult.status === 'rejected' && pendingDecisionResult.reason) ||
          (candidatesResult.status === 'rejected' && candidatesResult.reason);
        this.logger.error(
          `Morning briefing degraded (partial data): ${failure instanceof Error ? failure.message : String(failure)}`,
        );
      }

      const blockers = blockersResult.status === 'fulfilled' ? blockersResult.value : [];
      const pendingDecision =
        pendingDecisionResult.status === 'fulfilled' ? pendingDecisionResult.value : null;
      const candidates = candidatesResult.status === 'fulfilled' ? candidatesResult.value : [];

      // If every sub-fetch failed and we already have a cached briefing, prefer
      // serving the stale copy over persisting an empty one.
      if (
        degraded &&
        existing &&
        blockers.length === 0 &&
        !pendingDecision &&
        candidates.length === 0
      ) {
        return this.toResponse(existing, 'stale');
      }

      const blockerCandidates = blockers
        .slice(0, 5)
        .map((blocker) => this.applyProfileScore(this.blockerToAction(blocker), input.profile));
      const decisionCandidate = pendingDecision
        ? [this.applyProfileScore(this.pendingDecisionToAction(pendingDecision), input.profile)]
        : [];
      const ranked = await this.rankActions(
        input.organizationId,
        input.userId,
        input.profile,
        [...blockerCandidates, ...decisionCandidate, ...candidates],
        input.uiLayout,
      );

      return this.persistAndReturn({
        organizationId: input.organizationId,
        userId: input.userId,
        profile: input.profile,
        localDate,
        timezone,
        sourceHash,
        actions: ranked,
        activeBlockerCount: blockers.length,
        pendingDecision: pendingDecision ? this.toPendingDecision(pendingDecision) : null,
        degraded,
      });
    } catch (error) {
      this.logger.error(
        `Failed to generate morning briefing: ${error instanceof Error ? error.message : String(error)}`,
      );
      if (existing) return this.toResponse(existing, 'stale');
      return this.persistAndReturn({
        organizationId: input.organizationId,
        userId: input.userId,
        profile: input.profile,
        localDate,
        timezone,
        sourceHash,
        actions: [],
        activeBlockerCount: 0,
        pendingDecision: null,
        degraded: true,
      });
    }
  }

  async prewarmDueMorningBriefings(input?: {
    now?: Date;
    batchSize?: number;
    windowStartMinute?: number;
    windowEndMinute?: number;
  }): Promise<MorningBriefingSchedulerResult> {
    return this.prewarmDueDailyBriefings(input);
  }

  async prewarmDueDailyBriefings(input?: {
    now?: Date;
    batchSize?: number;
    windowStartMinute?: number;
    windowEndMinute?: number;
  }): Promise<BriefingSchedulerResult> {
    const locked = await this.acquireSchedulerLock();
    if (!locked) {
      this.logger.warn('Daily briefing scheduler lock is already held; skipping run');
      return {
        scanned: 0,
        due: 0,
        generated: 0,
        cached: 0,
        stale: 0,
        skipped: 0,
        failed: 0,
      };
    }

    const now = input?.now ?? new Date();
    const batchSize = input?.batchSize ?? 100;
    const windowStartMinute = input?.windowStartMinute ?? DEFAULT_MORNING_WINDOW_START_MINUTE;
    const windowEndMinute = input?.windowEndMinute ?? DEFAULT_MORNING_WINDOW_END_MINUTE;
    const result: BriefingSchedulerResult = {
      scanned: 0,
      due: 0,
      generated: 0,
      cached: 0,
      stale: 0,
      skipped: 0,
      failed: 0,
    };

    try {
      const pageSize = Math.max(batchSize * 5, 50);
      let offset = 0;

      while (result.generated + result.cached + result.stale < batchSize) {
        const eligibleUsers = await this.drizzle.db
          .select({
            organizationId: member.organizationId,
            userId: member.userId,
            membershipRole: member.role,
            jobTitle: users.jobTitle,
            userTimezone: users.timezone,
            orgTimezone: organizationSettings.timezone,
          })
          .from(member)
          .innerJoin(users, eq(users.id, member.userId))
          .leftJoin(
            organizationSettings,
            eq(organizationSettings.organizationId, member.organizationId),
          )
          .where(or(eq(member.role, 'pm'), sql`${users.jobTitle} IS NOT NULL`))
          .orderBy(asc(member.createdAt), asc(member.userId))
          .limit(pageSize)
          .offset(offset);

        if (eligibleUsers.length === 0) {
          break;
        }

        offset += eligibleUsers.length;

        for (const eligibleUser of eligibleUsers) {
          result.scanned++;
          const profile = resolveBriefingProfile({
            jobTitle: eligibleUser.jobTitle,
            membershipRole: eligibleUser.membershipRole,
          });
          if (!profile) {
            result.skipped++;
            continue;
          }

          const timezone = this.normalizeTimezone(
            eligibleUser.userTimezone || eligibleUser.orgTimezone || 'UTC',
          );
          const local = this.getLocalDateTime(timezone, now);
          if (
            local.localMinuteOfDay < windowStartMinute ||
            local.localMinuteOfDay > windowEndMinute
          ) {
            result.skipped++;
            continue;
          }

          result.due++;

          try {
            const briefing = await this.getDailyBriefing({
              organizationId: eligibleUser.organizationId,
              userId: eligibleUser.userId,
              profile,
              timezone,
            });
            result[briefing.freshness]++;
          } catch (error) {
            result.failed++;
            const code =
              error && typeof error === 'object' && 'code' in error
                ? ` (code: ${String((error as { code?: unknown }).code)})`
                : '';
            this.logger.error(
              `Failed to prewarm ${profile} daily briefing: ${error instanceof Error ? error.message : String(error)}${code}`,
            );
          }

          if (result.generated + result.cached + result.stale >= batchSize) {
            break;
          }
        }

        if (eligibleUsers.length < pageSize) {
          break;
        }
      }

      return result;
    } finally {
      await this.releaseSchedulerLock();
    }
  }

  async updateUserTimezone(input: { userId: string; timezone: string }): Promise<void> {
    const timezone = this.normalizeTimezone(input.timezone);
    await this.drizzle.db.update(users).set({ timezone }).where(eq(users.id, input.userId));
  }

  private async resolveTimezone(
    organizationId: string,
    userId: string,
    explicitTimezone?: string | null,
  ): Promise<string> {
    if (explicitTimezone) {
      return this.normalizeTimezone(explicitTimezone);
    }

    const [row] = await this.drizzle.db
      .select({
        userTimezone: users.timezone,
        orgTimezone: organizationSettings.timezone,
      })
      .from(users)
      .leftJoin(organizationSettings, eq(organizationSettings.organizationId, organizationId))
      .where(eq(users.id, userId))
      .limit(1);
    return this.normalizeTimezone(row?.userTimezone || row?.orgTimezone || 'UTC');
  }

  private normalizeTimezone(timezone: string): string {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(new Date());
      return timezone;
    } catch {
      return 'UTC';
    }
  }

  private getLocalDateTime(
    timezone: string,
    date = new Date(),
  ): {
    localDate: string;
    localMinuteOfDay: number;
  } {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    return {
      localDate: `${values.year}-${values.month}-${values.day}`,
      localMinuteOfDay: Number(values.hour ?? 0) * 60 + Number(values.minute ?? 0),
    };
  }

  private async acquireSchedulerLock(): Promise<boolean> {
    const result = await this.drizzle.db.execute<{ acquired: boolean }>(
      sql`SELECT pg_try_advisory_lock(hashtext(${SCHEDULER_LOCK_KEY})) AS acquired`,
    );
    return result.rows[0]?.acquired === true;
  }

  private async releaseSchedulerLock(): Promise<void> {
    await this.drizzle.db.execute(sql`SELECT pg_advisory_unlock(hashtext(${SCHEDULER_LOCK_KEY}))`);
  }

  private async getCached(
    organizationId: string,
    userId: string,
    localDate: string,
    profile: BriefingProfile,
  ) {
    const [existing] = await this.drizzle.db
      .select()
      .from(morningBriefings)
      .where(
        and(
          eq(morningBriefings.organizationId, organizationId),
          eq(morningBriefings.userId, userId),
          eq(morningBriefings.localDate, localDate),
          eq(morningBriefings.profile, profile),
        ),
      )
      .limit(1);
    return existing;
  }

  private toResponse(
    record: typeof morningBriefings.$inferSelect,
    freshness: 'cached' | 'generated' | 'stale',
  ): DailyBriefingResponse {
    const profile = (record.profile || 'pm') as BriefingProfile;
    const profileConfig = getBriefingProfileConfig(profile);
    return {
      id: record.id,
      profile,
      profileLabel: profileConfig.label,
      title: profileConfig.title,
      localDate: record.localDate,
      timezone: record.timezone,
      generatedAt: record.generatedAt.toISOString(),
      freshness,
      actions: record.actions,
      activeBlockerCount: record.activeBlockerCount,
      pendingDecision: record.pendingDecision ?? null,
    };
  }

  private async persistAndReturn(input: {
    organizationId: string;
    userId: string;
    profile: BriefingProfile;
    localDate: string;
    timezone: string;
    sourceHash: string;
    actions: MorningBriefingAction[];
    activeBlockerCount: number;
    pendingDecision: MorningBriefingPendingDecision | null;
    degraded?: boolean;
  }): Promise<DailyBriefingResponse> {
    const generatedAt = new Date();
    // Degraded briefings (built from partial data after a sub-fetch failure)
    // get a short TTL so the cache self-heals on the next request instead of
    // serving an empty/incomplete briefing for the full day.
    const ttlMs = input.degraded ? DEGRADED_BRIEFING_TTL_MS : FULL_BRIEFING_TTL_MS;
    const expiresAt = new Date(generatedAt.getTime() + ttlMs);
    const [record] = await this.drizzle.db
      .insert(morningBriefings)
      .values({
        organizationId: input.organizationId,
        userId: input.userId,
        profile: input.profile,
        localDate: input.localDate,
        timezone: input.timezone,
        sourceHash: input.sourceHash,
        actions: input.actions,
        activeBlockerCount: input.activeBlockerCount,
        pendingDecision: input.pendingDecision,
        generatedAt,
        expiresAt,
      })
      .onConflictDoUpdate({
        target: [
          morningBriefings.organizationId,
          morningBriefings.userId,
          morningBriefings.localDate,
          morningBriefings.profile,
        ],
        set: {
          timezone: input.timezone,
          sourceHash: input.sourceHash,
          actions: input.actions,
          activeBlockerCount: input.activeBlockerCount,
          pendingDecision: input.pendingDecision,
          generatedAt,
          expiresAt,
          updatedAt: generatedAt,
        },
      })
      .returning();
    return this.toResponse(record, 'generated');
  }

  async getActiveBlockersForOrganization(
    organizationId: string,
    profile: BriefingProfile,
  ): Promise<BlockerRecord[]> {
    return this.getActiveBlockers(organizationId, profile);
  }

  async resolveBlockerSourceMeeting(
    organizationId: string,
    blocker: BlockerRecord,
  ): Promise<{ id: string; title: string; dateLabel?: string } | null> {
    const normalizedSourceType = String(blocker.sourceType ?? '').toLowerCase();
    if (normalizedSourceType.includes('meeting') && blocker.sourceId) {
      const fromSource = await this.getMeetingSummaryForBlocker(
        organizationId,
        blocker.sourceId,
        blocker.sourceTitle,
      );
      if (fromSource) return fromSource;
    }

    const keywords = this.extractBlockerSearchKeywords(blocker);
    if (keywords.length === 0) return null;

    return this.findRecentMeetingMentioningBlocker(organizationId, keywords);
  }

  private extractBlockerSearchKeywords(blocker: BlockerRecord): string[] {
    const raw = [blocker.title, blocker.description, blocker.sourceTitle ?? '']
      .join(' ')
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, ' ')
      .split(/\s+/)
      .filter((word) => word.length > 3);
    return [...new Set(raw)].slice(0, 8);
  }

  private async getMeetingSummaryForBlocker(
    organizationId: string,
    meetingId: string,
    fallbackTitle: string | null,
  ): Promise<{ id: string; title: string; dateLabel?: string } | null> {
    if (!this.graphDb.isAvailable()) {
      if (!meetingId) return null;
      return {
        id: meetingId,
        title: fallbackTitle?.trim() || 'Source meeting',
      };
    }

    try {
      const result = await this.graphDb.runQuery(
        `
        MATCH (m:Meeting {id: $meetingId, organizationId: $orgId})
        RETURN
          m.id AS id,
          coalesce(m.title, $fallbackTitle, 'Source meeting') AS title,
          coalesce(m.startTime, m.createdAt) AS startTime
        LIMIT 1
        `,
        {
          meetingId,
          orgId: organizationId,
          fallbackTitle: fallbackTitle ?? 'Source meeting',
        },
      );

      if (result.records.length === 0) {
        return {
          id: meetingId,
          title: fallbackTitle?.trim() || 'Source meeting',
        };
      }

      const record = result.records[0].toObject() as {
        id: string;
        title: string;
        startTime?: string | null;
      };

      return {
        id: record.id,
        title: record.title,
        dateLabel: this.formatMeetingDateLabel(record.startTime),
      };
    } catch (error) {
      this.logger.warn(`Failed to resolve blocker meeting ${meetingId}: ${error}`);
      return {
        id: meetingId,
        title: fallbackTitle?.trim() || 'Source meeting',
      };
    }
  }

  private async findRecentMeetingMentioningBlocker(
    organizationId: string,
    keywords: string[],
  ): Promise<{ id: string; title: string; dateLabel?: string } | null> {
    if (!this.graphDb.isAvailable() || keywords.length === 0) return null;

    try {
      const result = await this.graphDb.runQuery(
        `
        MATCH (m:Meeting {organizationId: $orgId})
        WHERE m.summary IS NOT NULL OR m.title IS NOT NULL
        WITH m,
          toLower(coalesce(m.summary, '') + ' ' + coalesce(m.title, '')) AS haystack
        WHERE any(keyword IN $keywords WHERE haystack CONTAINS keyword)
        RETURN
          m.id AS id,
          coalesce(m.title, 'Meeting') AS title,
          coalesce(m.startTime, m.createdAt) AS startTime
        ORDER BY coalesce(m.startTime, m.createdAt) DESC
        LIMIT 1
        `,
        { orgId: organizationId, keywords },
      );

      if (result.records.length === 0) return null;

      const record = result.records[0].toObject() as {
        id: string;
        title: string;
        startTime?: string | null;
      };

      return {
        id: record.id,
        title: record.title,
        dateLabel: this.formatMeetingDateLabel(record.startTime),
      };
    } catch (error) {
      this.logger.warn(`Failed to find meeting for blocker keywords: ${error}`);
      return null;
    }
  }

  private formatMeetingDateLabel(value?: string | null): string | undefined {
    if (!value) return undefined;
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return undefined;
    return parsed.toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
    });
  }

  private async getActiveBlockers(
    organizationId: string,
    profile: BriefingProfile,
  ): Promise<BlockerRecord[]> {
    const result = await this.graphDb.runQuery(
      `
      MATCH (b:BlockerSignal {organizationId: $orgId})
      WHERE coalesce(b.status, 'ACTIVE') = 'ACTIVE'
      OPTIONAL MATCH (b)-[:BLOCKS]->(source)
      RETURN
        b.id AS id,
        coalesce(b.title, 'Active blocker') AS title,
        coalesce(b.description, b.evidenceSnippet, '') AS description,
        coalesce(b.severity, 'medium') AS severity,
        labels(source)[0] AS sourceType,
        source.id AS sourceId,
        coalesce(source.title, source.name, source.externalKey) AS sourceTitle,
        source.externalUrl AS sourceUrl,
        toString(coalesce(b.detectedAt, b.createdAt)) AS detectedAt
      ORDER BY
        CASE coalesce(b.severity, 'medium')
          WHEN 'high' THEN 3
          WHEN 'urgent' THEN 4
          WHEN 'med' THEN 2
          ELSE 1
        END DESC,
        b.detectedAt DESC
      LIMIT 25
      `,
      { orgId: organizationId },
    );
    const blockers = result.records.map((record) => record.toObject() as unknown as BlockerRecord);
    if (profile === 'pm') return blockers;
    return blockers.filter(
      (blocker) =>
        blocker.severity === 'urgent' ||
        blocker.severity === 'high' ||
        this.profileKeywordHits(profile, [
          blocker.title,
          blocker.description,
          blocker.sourceTitle,
          blocker.sourceType,
        ]) > 0,
    );
  }

  private async getPendingDecision(
    organizationId: string,
    userId: string,
    profile: BriefingProfile,
  ): Promise<DecisionRequestRecord | null> {
    const result = await this.graphDb.runQuery(
      `
      MATCH (r:DecisionRequest {organizationId: $orgId})
      WHERE coalesce(r.status, 'OPEN') = 'OPEN'
      OPTIONAL MATCH (u:User)-[:REQUESTED]->(r)
      OPTIONAL MATCH (r)-[:REQUESTS_RESPONSE_FOR]->(d:Decision)
      OPTIONAL MATCH (r)-[:RAISED_IN]->(m:Meeting)
      RETURN
        r.id AS id,
        coalesce(r.title, 'Decision needed') AS title,
        coalesce(r.question, r.description, r.title, '') AS question,
        u.name AS requestedByName,
        m.id AS sourceMeetingId,
        m.title AS sourceMeetingTitle,
        d.id AS sourceDecisionId,
        d.title AS sourceDecisionTitle,
        toString(coalesce(r.requestedAt, r.createdAt)) AS requestedAt,
        r.requestedForUserId AS requestedForUserId,
        r.requestedForProfile AS requestedForProfile
      ORDER BY r.requestedAt DESC
      LIMIT 10
      `,
      { orgId: organizationId },
    );
    const decisions = result.records.map(
      (record) =>
        record.toObject() as unknown as DecisionRequestRecord & {
          requestedForUserId?: string | null;
          requestedForProfile?: string | null;
        },
    );
    if (decisions.length === 0) return null;

    // Requests explicitly addressed to another user must never surface here,
    // even via the profile/pm fallback. Only requests with no specific
    // recipient (requestedForUserId null/unset) are eligible for the fallback.
    const unaddressed = decisions.filter(
      (decision) =>
        decision.requestedForUserId === null ||
        decision.requestedForUserId === undefined ||
        decision.requestedForUserId === userId,
    );

    return (
      decisions.find((decision) => decision.requestedForUserId === userId) ??
      unaddressed.find((decision) => decision.requestedForProfile === profile) ??
      unaddressed.find(
        (decision) =>
          profile === 'pm' ||
          this.profileKeywordHits(profile, [
            decision.title,
            decision.question,
            decision.sourceMeetingTitle,
            decision.sourceDecisionTitle,
          ]) > 0,
      ) ??
      null
    );
  }

  private async buildCandidates(
    organizationId: string,
    userId: string,
    profile: BriefingProfile,
  ): Promise<ActionCandidate[]> {
    const [orphanedDecisions, topicClusters, tasks, backlogRisks] = await Promise.all([
      this.decisions.listDecisions(organizationId, { status: 'orphaned', limit: 10 }),
      this.topics.getTopicClusters(organizationId, { userId, daysBack: 30 }),
      this.getPriorityTasks(organizationId, userId),
      this.getBacklogRisks(organizationId),
    ]);

    const decisionActions = orphanedDecisions
      .slice(0, 5)
      .map(
        (decision): ActionCandidate => ({
          id: `decision:${decision.id}`,
          title: `Create follow-up for ${decision.title}`,
          reason: 'This decision has no linked follow-up task in the knowledge graph.',
          priority: 'high',
          actionType: 'follow_up',
          cta: {
            label: 'Create follow-up',
            targetType: 'chat',
            prompt: `Create a follow-up task for the decision "${decision.title}" and include the meeting context.`,
          },
          sources: [
            {
              type: 'decision',
              id: decision.id,
              title: decision.title,
            },
          ],
          confidence: 0.84,
          score: 82,
        }),
      )
      .map((candidate) => this.applyProfileScore(candidate, profile));

    const stalledTopicActions = topicClusters
      .filter((topic) => topic.status === 'stalled')
      .slice(0, 3)
      .map(
        (topic): ActionCandidate => ({
          id: `topic:${topic.name}`,
          title: `Resolve stalled topic: ${topic.name}`,
          reason: 'This topic is recurring and still has unresolved decisions.',
          priority: 'medium',
          actionType: 'schedule_discussion',
          cta: {
            label: 'Plan discussion',
            targetType: 'chat',
            prompt: `Plan the next discussion for the stalled topic "${topic.name}" using recent meetings and decisions.`,
          },
          sources: [
            {
              type: 'topic',
              id: topic.name,
              title: topic.name,
            },
            ...topic.decisions.slice(0, 1).map((decision) => ({
              type: 'decision' as const,
              id: decision.id,
              title: decision.title,
            })),
          ],
          confidence: 0.72,
          score: 55 + topic.meetingCount,
        }),
      )
      .map((candidate) => this.applyProfileScore(candidate, profile));

    const taskActions = tasks
      .map(
        (task): ActionCandidate => ({
          id: `task:${task.id}`,
          title: `Review ${task.externalKey}: ${task.title}`,
          reason:
            task.dueDate && task.dueDate < new Date()
              ? 'This high-priority task is overdue.'
              : 'This task is marked urgent or high priority and still active.',
          priority: task.priority === 'URGENT' ? 'urgent' : 'high',
          actionType: 'prioritize_task',
          cta: {
            label: 'Open task',
            targetType: 'task',
            targetId: task.id,
          },
          sources: [
            {
              type: 'task',
              id: task.id,
              title: `${task.externalKey}: ${task.title}`,
              url: task.externalUrl,
            },
          ],
          confidence: 0.78,
          score: task.priority === 'URGENT' ? 78 : 68,
        }),
      )
      .map((candidate) => this.applyProfileScore(candidate, profile));

    const backlogActions = backlogRisks
      .slice(0, MAX_BACKLOG_RISK_ACTIONS)
      .map((risk): ActionCandidate => {
        const projectName = risk.project_name || `${risk.provider_type} backlog`;
        const unattendedCount = Number(risk.unassigned_no_due_count);
        const staleCount = Number(risk.stale_unattended_count);
        const isSevere = staleCount >= 10 || unattendedCount >= 20;
        return {
          id: `backlog-risk:${risk.provider_type}:${risk.project_id}`,
          title:
            `Triage ${unattendedCount} ownerless tasks without due dates in ${projectName}`.slice(
              0,
              120,
            ),
          reason:
            staleCount > 0
              ? `${unattendedCount} tasks have no assignee or due date; ${staleCount} have not moved in ${BACKLOG_STALE_AFTER_DAYS}+ days.`
              : `${unattendedCount} tasks have no assignee or due date and need triage.`,
          priority: isSevere ? 'urgent' : 'high',
          actionType: 'triage_backlog',
          cta: {
            label: 'Triage backlog',
            targetType: 'chat',
            prompt: `Help me triage the ${projectName} backlog in ${risk.provider_type} project ID ${risk.project_id}. Start with the ${unattendedCount} tasks that have no assignee or due date${staleCount > 0 ? `, prioritizing the ${staleCount} untouched for ${BACKLOG_STALE_AFTER_DAYS}+ days` : ''}. Use the exact backlog-risk task list and propose owners, priorities, and due dates without changing anything until I confirm.`,
          },
          sources: risk.representative_tasks.map((task) => ({
            type: 'task' as const,
            id: task.id,
            title: `${task.externalKey}: ${task.title}`,
            url: task.url,
          })),
          confidence: isSevere ? 0.94 : 0.86,
          score: isSevere ? 94 : 84,
        };
      })
      .filter((candidate) => candidate.sources.length > 0)
      .map((candidate) => this.applyProfileScore(candidate, profile));

    return [...decisionActions, ...stalledTopicActions, ...taskActions, ...backlogActions].filter(
      (candidate) => candidate.sources.length > 0,
    );
  }

  private async getBacklogRisks(organizationId: string): Promise<BacklogRiskRow[]> {
    const result = await this.drizzle.db.execute<BacklogRiskRow>(sql`
      WITH open_tasks AS (
        SELECT DISTINCT ON (
          provider_type,
          coalesce(project_id, 'workspace:' || connection_id),
          external_key
        )
          id,
          external_key,
          title,
          external_url,
          provider_type::text AS provider_type,
          coalesce(project_id, 'workspace:' || connection_id) AS project_id,
          coalesce(nullif(project_name, ''), initcap(lower(provider_type::text)) || ' backlog') AS project_name,
          due_date,
          assignee_external_id,
          coalesce(external_updated_at, external_created_at, created_at) AS activity_at
        FROM external_tasks
        WHERE organization_id = ${organizationId}
          AND status NOT IN ('DONE', 'CANCELLED')
        ORDER BY
          provider_type,
          coalesce(project_id, 'workspace:' || connection_id),
          external_key,
          coalesce(external_updated_at, external_created_at, created_at) DESC
      ),
      risk_groups AS (
        SELECT
          provider_type,
          project_id,
          max(project_name) AS project_name,
          count(*)::int AS open_count,
          count(*) FILTER (WHERE due_date IS NULL)::int AS no_due_count,
          count(*) FILTER (WHERE assignee_external_id IS NULL)::int AS unassigned_count,
          count(*) FILTER (
            WHERE assignee_external_id IS NULL AND due_date IS NULL
          )::int AS unassigned_no_due_count,
          count(*) FILTER (
            WHERE assignee_external_id IS NULL
              AND due_date IS NULL
              AND activity_at < now() - interval '${sql.raw(String(BACKLOG_STALE_AFTER_DAYS))} days'
          )::int AS stale_unattended_count
        FROM open_tasks
        GROUP BY provider_type, project_id
        HAVING count(*) FILTER (
          WHERE assignee_external_id IS NULL AND due_date IS NULL
        ) >= 3
        OR count(*) FILTER (
          WHERE assignee_external_id IS NULL
            AND due_date IS NULL
            AND activity_at < now() - interval '${sql.raw(String(BACKLOG_STALE_AFTER_DAYS))} days'
        ) > 0
      )
      SELECT
        risk_groups.*,
        coalesce(
          (
            SELECT jsonb_agg(
              jsonb_build_object(
                'id', evidence.id,
                'externalKey', evidence.external_key,
                'title', evidence.title,
                'url', evidence.external_url
              )
              ORDER BY evidence.activity_at ASC
            )
            FROM (
              SELECT candidate.id, candidate.external_key, candidate.title,
                candidate.external_url, candidate.activity_at
              FROM open_tasks candidate
              WHERE candidate.provider_type = risk_groups.provider_type
                AND candidate.project_id = risk_groups.project_id
                AND candidate.assignee_external_id IS NULL
                AND candidate.due_date IS NULL
              ORDER BY candidate.activity_at ASC
              LIMIT 3
            ) evidence
          ),
          '[]'::jsonb
        ) AS representative_tasks
      FROM risk_groups
      ORDER BY stale_unattended_count DESC, unassigned_no_due_count DESC, no_due_count DESC
      LIMIT 5
    `);
    return result.rows;
  }

  private async buildSourceHash(organizationId: string, localDate: string): Promise<string> {
    const result = await this.drizzle.db.execute<Record<string, unknown>>(sql`
      SELECT
        max(external_updated_at) AS task_max,
        count(*) FILTER (WHERE status NOT IN ('DONE', 'CANCELLED'))::int AS open_count,
        count(*) FILTER (
          WHERE status NOT IN ('DONE', 'CANCELLED') AND due_date IS NULL
        )::int AS no_due_count,
        count(*) FILTER (
          WHERE status NOT IN ('DONE', 'CANCELLED')
            AND assignee_external_id IS NULL
            AND due_date IS NULL
        )::int AS unattended_count,
        count(*) FILTER (
          WHERE status NOT IN ('DONE', 'CANCELLED')
            AND assignee_external_id IS NULL
            AND due_date IS NULL
            AND coalesce(external_updated_at, external_created_at, created_at) < now() - interval '30 days'
        )::int AS stale_unattended_count
      FROM external_tasks
      WHERE organization_id = ${organizationId}
    `);
    return createHash('sha256')
      .update(
        JSON.stringify({
          version: BRIEFING_SIGNAL_VERSION,
          localDate,
          taskSignals: result.rows[0] ?? {},
        }),
      )
      .digest('hex');
  }

  private async getPriorityTasks(organizationId: string, userId: string) {
    return this.drizzle.db
      .select()
      .from(externalTasks)
      .where(
        and(
          eq(externalTasks.organizationId, organizationId),
          sql`${externalTasks.status} NOT IN ('DONE', 'CANCELLED')`,
          sql`(${externalTasks.priority} IN ('URGENT', 'HIGH') OR ${externalTasks.dueDate} < NOW())`,
          sql`(${externalTasks.assigneeUserId} = ${userId} OR ${externalTasks.assigneeUserId} IS NULL)`,
        ),
      )
      .orderBy(desc(externalTasks.priority), sql`${externalTasks.dueDate} ASC NULLS LAST`)
      .limit(8);
  }

  private blockerToAction(blocker: BlockerRecord): ActionCandidate {
    const source = this.sourceFromBlocker(blocker);
    return {
      id: `blocker:${blocker.id}`,
      title: blocker.title,
      reason: blocker.description || 'The knowledge graph marked this as an active blocker.',
      priority: blocker.severity === 'high' || blocker.severity === 'urgent' ? 'urgent' : 'high',
      actionType: 'review_blocker',
      cta:
        source?.type === 'meeting'
          ? { label: 'Open meeting', targetType: 'meeting', targetId: source.id }
          : source?.type === 'task'
            ? { label: 'Open task', targetType: 'task', targetId: source.id }
            : {
                label: 'Investigate',
                targetType: 'chat',
                prompt: `Investigate this active blocker: ${blocker.title}`,
              },
      sources: [
        {
          type: 'blocker',
          id: blocker.id,
          title: blocker.title,
        },
        ...(source ? [source] : []),
      ],
      confidence: blocker.severity === 'high' ? 0.9 : 0.8,
      score: blocker.severity === 'high' ? 100 : 88,
    };
  }

  private sourceFromBlocker(blocker: BlockerRecord): MorningBriefingSource | null {
    if (!blocker.sourceId) return null;
    const normalized = String(blocker.sourceType ?? '').toLowerCase();
    const type = normalized.includes('task')
      ? 'task'
      : normalized.includes('meeting')
        ? 'meeting'
        : normalized.includes('decision')
          ? 'decision'
          : null;
    if (!type) return null;
    return {
      type,
      id: blocker.sourceId,
      title: blocker.sourceTitle || blocker.sourceId,
      url: blocker.sourceUrl || undefined,
    };
  }

  private pendingDecisionToAction(decision: DecisionRequestRecord): ActionCandidate {
    const pending = this.toPendingDecision(decision);
    return {
      id: `decision-request:${decision.id}`,
      title: pending.title,
      reason: pending.question,
      priority: 'urgent',
      actionType: 'respond_decision',
      cta: {
        label: 'Respond',
        targetType: pending.sourceMeetingId ? 'meeting' : 'chat',
        targetId: pending.sourceMeetingId ?? undefined,
        prompt: pending.sourceMeetingId
          ? undefined
          : `Help me respond to this pending decision: ${pending.question}`,
      },
      sources: pending.sources,
      confidence: 0.88,
      score: 96,
    };
  }

  private toPendingDecision(decision: DecisionRequestRecord): MorningBriefingPendingDecision {
    const sources: MorningBriefingPendingDecision['sources'] = [
      {
        type: 'decision',
        id: decision.id,
        title: decision.title,
      },
    ];
    if (decision.sourceMeetingId) {
      sources.push({
        type: 'meeting',
        id: decision.sourceMeetingId,
        title: decision.sourceMeetingTitle || 'Source meeting',
      });
    }
    if (decision.sourceDecisionId) {
      sources.push({
        type: 'decision',
        id: decision.sourceDecisionId,
        title: decision.sourceDecisionTitle || 'Source decision',
      });
    }
    return {
      id: decision.id,
      title: decision.title,
      question: decision.question,
      requestedByName: decision.requestedByName,
      sourceMeetingId: decision.sourceMeetingId,
      sources,
    };
  }

  private applyProfileScore(candidate: ActionCandidate, profile: BriefingProfile): ActionCandidate {
    const keywordHits = this.profileKeywordHits(profile, [
      candidate.title,
      candidate.reason,
      candidate.actionType,
      ...candidate.sources.map((source) => `${source.type} ${source.title}`),
    ]);
    const profileBoost = keywordHits * 8;
    const executiveBoost =
      profile !== 'pm' && candidate.sources.length > 1 && candidate.priority !== 'medium' ? 6 : 0;

    return {
      ...candidate,
      score: candidate.score + profileBoost + executiveBoost,
      confidence: Math.min(0.98, candidate.confidence + Math.min(keywordHits, 3) * 0.02),
    };
  }

  private profileKeywordHits(
    profile: BriefingProfile,
    values: Array<string | null | undefined>,
  ): number {
    const haystack = values.filter(Boolean).join(' ').toLowerCase();
    if (!haystack) return 0;
    return getBriefingProfileConfig(profile).keywords.filter((keyword) =>
      haystack.includes(keyword.toLowerCase()),
    ).length;
  }

  private async rankActions(
    organizationId: string,
    userId: string,
    profile: BriefingProfile,
    candidates: ActionCandidate[],
    uiLayout?: string,
  ): Promise<MorningBriefingAction[]> {
    const evidenceBacked = candidates.filter((candidate) => candidate.sources.length > 0);
    const deterministic = [...evidenceBacked]
      .sort((a, b) => b.score - a.score || b.confidence - a.confidence)
      .slice(0, MAX_ACTIONS);

    if (evidenceBacked.length === 0) {
      return [];
    }

    if (!this.ai.isAvailable()) {
      return deterministic.map((item) => this.stripScore(item));
    }

    const isBento = uiLayout === 'bento-grid';
    const schema = getBriefingSchema(uiLayout);
    const systemContent = isBento
      ? `${getBriefingProfileConfig(profile).rankingInstruction} ${BENTO_FORMAT_INSTRUCTION} Generate the final user-facing daily briefing actions from the provided evidence only. Return at most ${MAX_ACTIONS} actions. Every action id must be copied from the evidence list. Do not invent facts, sources, IDs, or recommendations.`
      : `${getBriefingProfileConfig(profile).rankingInstruction} Generate the final user-facing daily briefing actions from the provided evidence only. Return at most ${MAX_ACTIONS} actions. Every action id must be copied from the evidence list. Do not invent facts, sources, IDs, or recommendations.`;

    try {
      const output = await this.ai.generateStructuredOutput({
        model: BRIEFING_MODEL,
        schema,
        temperature: 0.1,
        analytics: {
          distinctId: userId,
          traceId: `daily_briefing_${profile}_${organizationId}_${userId}_${Date.now()}`,
          groups: { organization: organizationId },
          privacyMode: true,
          properties: {
            aiSurface: 'gateway-daily-briefing',
            briefingProfile: profile,
            candidateCount: evidenceBacked.length,
            uiLayout: uiLayout ?? 'default',
          },
        },
        messages: [
          {
            role: 'system',
            content: systemContent,
          },
          {
            role: 'user',
            content: JSON.stringify(
              evidenceBacked.map((candidate) => ({
                id: candidate.id,
                title: candidate.title,
                reason: candidate.reason,
                priority: candidate.priority,
                actionType: candidate.actionType,
                confidence: candidate.confidence,
                score: candidate.score,
                sources: candidate.sources,
              })),
            ),
          },
        ],
      });

      const byId = new Map(evidenceBacked.map((candidate) => [candidate.id, candidate]));
      const generated = output.actions
        .map((action) => {
          const candidate = byId.get(action.id);
          if (!candidate) return null;
          return this.mergeGeneratedAction(candidate, action);
        })
        .filter((action): action is ActionCandidate => Boolean(action))
        .slice(0, MAX_ACTIONS);
      const generatedIds = new Set(generated.map((item) => item.id));
      const merged = [
        ...generated,
        ...deterministic.filter((item) => !generatedIds.has(item.id)),
      ].slice(0, MAX_ACTIONS);
      return merged.map((item) => this.stripScore(item));
    } catch (error) {
      this.logger.warn(
        `AI daily briefing generation failed, using deterministic evidence order: ${String(error)}`,
      );
      return deterministic.map((item) => this.stripScore(item));
    }
  }

  private mergeGeneratedAction(
    candidate: ActionCandidate,
    generated: z.infer<typeof GeneratedBriefingActionSchema>,
  ): ActionCandidate {
    const cta = {
      ...candidate.cta,
      label: generated.ctaLabel,
      prompt:
        candidate.cta.targetType === 'chat'
          ? (generated.chatPrompt ?? candidate.cta.prompt)
          : candidate.cta.prompt,
    };

    return {
      ...candidate,
      title: generated.title,
      reason: generated.reason,
      cta,
      confidence: generated.confidence ?? candidate.confidence,
    };
  }

  private stripScore(action: ActionCandidate): MorningBriefingAction {
    const { score: _score, ...rest } = action;
    return {
      ...rest,
      id: rest.id || createId(),
    };
  }
}
