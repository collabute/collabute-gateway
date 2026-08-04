import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { and, asc, desc, eq, gte, lte, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { OpenRouterService, PROACTIVE_DECK_MODEL } from '@/intelligence/ai';
import { ConfigService } from '@/core/config/config.service';
import {
  getBriefingProfileConfig,
  resolveBriefingProfile,
  type BriefingProfile,
} from '@/core/common/briefing-profiles';
import { DrizzleService } from '@/database/drizzle.service';
import {
  calendarEvents,
  externalTasks,
  member,
  organizationIntegrationSettings,
  organizationSettings,
  proactiveDecks,
  slackSuggestions,
  slackWorkspaces,
  taskProviderConnections,
  users,
} from '@/database/schema';
import {
  INTERNAL_CONTEXT_HEADER,
  INTERNAL_CONTEXT_TTL_MS,
  signInternalContext,
} from '@/edge/proxy/internal-context';
import { MorningBriefingService } from './morning-briefing.service';
import { buildCalendarProactiveCandidate } from '../utils/calendar-briefing.util';
import type {
  DailyBriefingResponse,
  MorningBriefingAction,
  ProactiveCard,
  ProactiveCardPriority,
  ProactiveCardSourceType,
  ProactiveDeckResponse,
  ProactiveDeckSlot,
  ProjectHealthSignal,
} from '../insight-engine.types';

const MAX_VISIBLE_CARDS = 4;
const MAX_PROJECT_TASK_CARDS = 3;
const SCHEDULER_LOCK_KEY = 'collabute:proactive-deck-scheduler';
const PROACTIVE_DECK_SIGNAL_VERSION = 'backlog-risk-v3';

const SLOT_WINDOWS: Record<ProactiveDeckSlot, { start: number; end: number }> = {
  morning: { start: 7 * 60, end: 9 * 60 + 30 },
  afternoon: { start: 12 * 60, end: 14 * 60 },
  night: { start: 17 * 60 + 30, end: 19 * 60 + 30 },
};

const GeneratedCardSchema = z.object({
  id: z.string(),
  title: z.string().min(4).max(120),
  body: z.string().min(8).max(280),
  ctaLabel: z.string().min(2).max(40).optional(),
  confidence: z.number().min(0).max(1).optional(),
});

const BENTO_CARD_SCHEMA = z.object({
  id: z.string(),
  title: z.string().min(4).max(60),
  body: z.string().min(8).max(200),
  ctaLabel: z.string().min(2).max(20).optional(),
  confidence: z.number().min(0).max(1).optional(),
});

const GeneratedDeckSchema = z.object({
  cards: z.array(GeneratedCardSchema).max(MAX_VISIBLE_CARDS),
});

const BENTO_DECK_SCHEMA = z.object({
  cards: z.array(BENTO_CARD_SCHEMA).max(MAX_VISIBLE_CARDS),
});

function getDeckSchema(uiLayout?: string) {
  return uiLayout === 'bento-grid' ? BENTO_DECK_SCHEMA : GeneratedDeckSchema;
}

const BENTO_FORMAT_INSTRUCTION = `
[UI FORMAT — BENTO GRID]
The client renders these cards as compact tiles in a 3-column bento grid.
Each card has ~14px padding and 12px body text. Space is extremely limited.

Constraints:
- title: max 60 chars, fit on one line in a ~200px-wide card. Be specific and actionable.
- body: max 200 chars, fit in ~3 lines at 12px font. Use plain text only.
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
- No duplicate titles across cards
`;

interface ProactiveCardCandidate extends ProactiveCard {
  score: number;
}

interface ProjectTaskAggregateRow extends Record<string, unknown> {
  project_id: string;
  project_name: string | null;
  provider_type: string;
  open_count: number;
  overdue_count: number;
  high_priority_count: number;
  blocked_state_count: number;
  no_due_count: number;
  unassigned_count: number;
  unassigned_no_due_count: number;
  stale_unattended_count: number;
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

interface ProjectSprintSummary {
  sprintStatus: string;
  sprintDetail: string;
  daysRemaining: number | null;
  openIssueCount: number;
  inProgressCount: number;
}

interface ProactiveDeckGenerationInput {
  userId: string;
  organizationId: string;
  profile: BriefingProfile;
  timezone: string;
  uiLayout?: string;
  localDate: string;
  slot: ProactiveDeckSlot;
  sourceHash: string;
  existing?: typeof proactiveDecks.$inferSelect;
}

export interface ProactiveDeckSchedulerResult {
  scanned: number;
  due: number;
  generated: number;
  cached: number;
  stale: number;
  skipped: number;
  failed: number;
}

@Injectable()
export class ProactiveDeckService {
  private readonly logger = new Logger(ProactiveDeckService.name);
  private readonly backgroundRefreshes = new Map<string, Promise<void>>();

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly morningBriefing: MorningBriefingService,
    private readonly ai: OpenRouterService,
    private readonly config: ConfigService,
  ) {}

  async getProactiveDeck(input: {
    userId: string;
    organizationId: string;
    profile: BriefingProfile;
    timezone?: string | null;
    uiLayout?: string;
    refreshReason?: 'calendar_check' | 'manual' | null;
    waitForRefresh?: boolean;
  }): Promise<ProactiveDeckResponse> {
    const timezone = await this.resolveTimezone(input.organizationId, input.userId, input.timezone);
    const local = this.getLocalDateTime(timezone);
    const slot = this.slotForMinute(local.localMinuteOfDay);
    const now = new Date();
    const [sourceHash, existing] = await Promise.all([
      this.buildSourceHash(input.organizationId, input.userId),
      this.getCached({
        organizationId: input.organizationId,
        userId: input.userId,
        profile: input.profile,
        localDate: local.localDate,
        slot,
      }),
    ]);

    if (
      existing &&
      existing.expiresAt > now &&
      existing.sourceHash === sourceHash &&
      !input.refreshReason
    ) {
      return this.toResponse(existing, 'cached');
    }

    const generationInput: ProactiveDeckGenerationInput = {
      userId: input.userId,
      organizationId: input.organizationId,
      profile: input.profile,
      timezone,
      uiLayout: input.uiLayout,
      localDate: local.localDate,
      slot,
      sourceHash,
      existing,
    };

    if (existing && !input.refreshReason && !input.waitForRefresh) {
      this.scheduleBackgroundRefresh(generationInput);
      return this.toResponse(existing, 'stale');
    }

    return this.generateDeck(generationInput);
  }

  private scheduleBackgroundRefresh(input: ProactiveDeckGenerationInput): void {
    const key = [
      input.organizationId,
      input.userId,
      input.profile,
      input.localDate,
      input.slot,
    ].join(':');
    if (this.backgroundRefreshes.has(key)) return;

    const refresh = this.generateDeck(input)
      .then(() => undefined)
      .catch((error) => {
        this.logger.error(
          `Failed to refresh proactive deck in the background: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      })
      .finally(() => {
        this.backgroundRefreshes.delete(key);
      });
    this.backgroundRefreshes.set(key, refresh);
  }

  private async generateDeck(input: ProactiveDeckGenerationInput): Promise<ProactiveDeckResponse> {
    try {
      const dailyBriefing = await this.morningBriefing.getDailyBriefing({
        userId: input.userId,
        organizationId: input.organizationId,
        profile: input.profile,
        timezone: input.timezone,
        uiLayout: input.uiLayout,
      });
      const [candidates, projectTaskCandidates] = await Promise.all([
        this.buildCandidates({
          userId: input.userId,
          organizationId: input.organizationId,
          profile: input.profile,
          timezone: input.timezone,
          dailyBriefing,
        }),
        this.buildProjectTaskCards({
          userId: input.userId,
          organizationId: input.organizationId,
          profile: input.profile,
        }),
      ]);
      const coveredProjectIds = new Set(
        candidates
          .map((candidate) => /^briefing:backlog-risk:[^:]+:(.+)$/.exec(candidate.id)?.[1])
          .filter((projectId): projectId is string => Boolean(projectId)),
      );
      const ranked = await this.rankCards({
        userId: input.userId,
        organizationId: input.organizationId,
        profile: input.profile,
        candidates: [
          ...candidates,
          ...projectTaskCandidates.filter(
            (candidate) =>
              !coveredProjectIds.has(candidate.richContent?.projectTask?.projectId ?? ''),
          ),
        ],
        uiLayout: input.uiLayout,
      });

      return this.persistAndReturn({
        organizationId: input.organizationId,
        userId: input.userId,
        profile: input.profile,
        localDate: input.localDate,
        timezone: input.timezone,
        slot: input.slot,
        sourceHash: input.sourceHash,
        cards: ranked,
        projectTaskCards: [],
      });
    } catch (error) {
      this.logger.error('Failed to generate proactive deck', error);
      if (input.existing) return this.toResponse(input.existing, 'stale');
      return this.persistAndReturn({
        organizationId: input.organizationId,
        userId: input.userId,
        profile: input.profile,
        localDate: input.localDate,
        timezone: input.timezone,
        slot: input.slot,
        sourceHash: input.sourceHash,
        cards: [],
        projectTaskCards: [],
      });
    }
  }

  async prewarmDueProactiveDecks(input?: {
    now?: Date;
    batchSize?: number;
  }): Promise<ProactiveDeckSchedulerResult> {
    const locked = await this.acquireSchedulerLock();
    if (!locked) {
      this.logger.warn('Proactive deck scheduler lock is already held; skipping run');
      return this.emptySchedulerResult();
    }

    const now = input?.now ?? new Date();
    const batchSize = input?.batchSize ?? 100;
    const result = this.emptySchedulerResult();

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

        if (eligibleUsers.length === 0) break;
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
          const dueSlot = this.dueSlotForMinute(local.localMinuteOfDay);
          if (!dueSlot) {
            result.skipped++;
            continue;
          }

          result.due++;
          try {
            const deck = await this.getProactiveDeck({
              organizationId: eligibleUser.organizationId,
              userId: eligibleUser.userId,
              profile,
              timezone,
              waitForRefresh: true,
            });
            result[deck.freshness]++;
          } catch (error) {
            result.failed++;
            this.logger.error(
              `Failed to prewarm ${profile} proactive deck for user ${eligibleUser.userId} in org ${eligibleUser.organizationId}`,
              error,
            );
          }

          if (result.generated + result.cached + result.stale >= batchSize) break;
        }

        if (eligibleUsers.length < pageSize) break;
      }

      return result;
    } finally {
      await this.releaseSchedulerLock();
    }
  }

  private emptySchedulerResult(): ProactiveDeckSchedulerResult {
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

  private async buildCandidates(input: {
    userId: string;
    organizationId: string;
    profile: BriefingProfile;
    timezone: string;
    dailyBriefing: DailyBriefingResponse;
  }): Promise<ProactiveCardCandidate[]> {
    const [calendar, slack, integration, mcp] = await Promise.all([
      this.buildCalendarCandidates({
        userId: input.userId,
        organizationId: input.organizationId,
        timezone: input.timezone,
      }),
      this.buildSlackCandidates(input),
      this.buildIntegrationCandidates(input),
      this.buildMcpCandidates(input),
    ]);

    const daily = input.dailyBriefing.actions.map((action) =>
      this.fromBriefingAction(action, input.dailyBriefing),
    );

    return [...daily, ...calendar, ...slack, ...integration, ...mcp].filter(
      (card) => card.sources.length > 0 && card.confidence >= 0.55,
    );
  }

  private async buildCalendarCandidates(input: {
    userId: string;
    organizationId: string;
    timezone: string;
  }): Promise<ProactiveCardCandidate[]> {
    const now = new Date();
    const nextDay = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    const events = await this.drizzle.db
      .select()
      .from(calendarEvents)
      .where(
        and(
          eq(calendarEvents.userId, input.userId),
          eq(calendarEvents.organizationId, input.organizationId),
          gte(calendarEvents.startTime, now),
          lte(calendarEvents.startTime, nextDay),
          eq(calendarEvents.isDismissed, false),
        ),
      )
      .orderBy(asc(calendarEvents.startTime))
      .limit(8);

    return events.slice(0, 3).map((event, index) =>
      buildCalendarProactiveCandidate(
        {
          id: event.id,
          title: event.title,
          startTime: event.startTime,
          endTime: event.endTime,
          location: event.location,
          meetingUrl: event.meetingUrl,
          attendees: event.attendees,
          attendeeProfiles: event.attendeeProfiles,
        },
        {
          timezone: input.timezone,
          index,
          referenceDate: now,
        },
      ),
    );
  }

  private async buildProjectTaskCards(input: {
    userId: string;
    organizationId: string;
    profile: BriefingProfile;
  }): Promise<ProactiveCardCandidate[]> {
    const projectRows = await this.drizzle.db.execute<ProjectTaskAggregateRow>(sql`
      WITH open_tasks AS (
        SELECT DISTINCT ON (provider_type, project_id, external_key)
          id,
          external_key,
          project_id,
          project_name,
          provider_type,
          due_date,
          priority,
          assignee_external_id,
          provider_metadata,
          coalesce(external_updated_at, external_created_at, created_at) AS activity_at
        FROM external_tasks
        WHERE organization_id = ${input.organizationId}
          AND project_id IS NOT NULL
          AND status NOT IN ('DONE', 'CANCELLED')
        ORDER BY
          provider_type,
          project_id,
          external_key,
          coalesce(external_updated_at, external_created_at, created_at) DESC
      )
      SELECT
        project_id,
        max(project_name) AS project_name,
        max(provider_type::text) AS provider_type,
        count(*)::int AS open_count,
        count(*) FILTER (WHERE due_date IS NOT NULL AND due_date < now())::int AS overdue_count,
        count(*) FILTER (WHERE priority IN ('HIGH', 'URGENT'))::int AS high_priority_count,
        count(*) FILTER (WHERE due_date IS NULL)::int AS no_due_count,
        count(*) FILTER (WHERE assignee_external_id IS NULL)::int AS unassigned_count,
        count(*) FILTER (
          WHERE assignee_external_id IS NULL AND due_date IS NULL
        )::int AS unassigned_no_due_count,
        count(*) FILTER (
          WHERE assignee_external_id IS NULL
            AND due_date IS NULL
            AND activity_at < now() - interval '30 days'
        )::int AS stale_unattended_count,
        count(*) FILTER (
          WHERE lower(coalesce(provider_metadata->>'stateName', '')) LIKE '%block%'
        )::int AS blocked_state_count
      FROM open_tasks
      GROUP BY project_id
      ORDER BY
        count(*) FILTER (
          WHERE assignee_external_id IS NULL
            AND due_date IS NULL
            AND activity_at < now() - interval '30 days'
        ) DESC,
        count(*) FILTER (WHERE due_date IS NOT NULL AND due_date < now()) DESC,
        count(*) FILTER (WHERE priority IN ('HIGH', 'URGENT')) DESC,
        max(activity_at) DESC NULLS LAST
    `);

    if (projectRows.rows.length === 0) return [];

    const [blockers, projectTasks] = await Promise.all([
      this.morningBriefing.getActiveBlockersForOrganization(input.organizationId, input.profile),
      this.drizzle.db
        .select({
          id: externalTasks.id,
          projectId: externalTasks.projectId,
          externalKey: externalTasks.externalKey,
        })
        .from(externalTasks)
        .where(
          and(
            eq(externalTasks.organizationId, input.organizationId),
            sql`${externalTasks.projectId} IS NOT NULL`,
            sql`${externalTasks.status} NOT IN ('DONE', 'CANCELLED')`,
          ),
        ),
    ]);

    const tasksByProject = new Map<string, Array<{ id: string; externalKey: string }>>();
    for (const task of projectTasks) {
      if (!task.projectId) continue;
      const bucket = tasksByProject.get(task.projectId) ?? [];
      bucket.push({ id: task.id, externalKey: task.externalKey });
      tasksByProject.set(task.projectId, bucket);
    }

    const cards = await Promise.all(
      projectRows.rows.map(async (row) => {
        const projectId = row.project_id;
        const projectName = row.project_name?.trim() || 'Project';
        const provider = row.provider_type === 'JIRA' ? 'jira' : 'linear';
        const providerType = provider as ProactiveCardSourceType;
        const projectTaskIds = new Set((tasksByProject.get(projectId) ?? []).map((t) => t.id));
        const projectTaskKeys = new Set(
          (tasksByProject.get(projectId) ?? []).map((t) => t.externalKey.toLowerCase()),
        );

        const topBlocker = this.pickTopBlockerForProject({
          blockers,
          projectId,
          projectName,
          projectTaskIds,
          projectTaskKeys,
        });

        const sourceMeeting = topBlocker
          ? await this.morningBriefing.resolveBlockerSourceMeeting(input.organizationId, topBlocker)
          : null;

        const sprint = await this.fetchProjectSprintSummary({
          organizationId: input.organizationId,
          userId: input.userId,
          projectId,
          providerType: row.provider_type,
        });

        const health = this.computeProjectHealth({
          overdueCount: row.overdue_count,
          highPriorityCount: row.high_priority_count,
          blockedStateCount: row.blocked_state_count,
          unattendedCount: row.unassigned_no_due_count,
          staleUnattendedCount: row.stale_unattended_count,
          topBlocker,
          daysRemaining: sprint.daysRemaining,
          openIssueCount: row.open_count,
        });

        const title = topBlocker
          ? `${projectName}: unblock ${topBlocker.title}`
          : row.stale_unattended_count > 0
            ? `${projectName}: ${row.stale_unattended_count} unattended tasks need triage`
            : row.unassigned_no_due_count > 0
              ? `${projectName}: ${row.unassigned_no_due_count} ownerless tasks need triage`
              : row.overdue_count > 0
                ? `${projectName}: ${row.overdue_count} overdue tasks need attention`
                : row.high_priority_count > 0
                  ? `${projectName}: ${row.high_priority_count} high-priority tasks need review`
                  : `${projectName}: review ${row.open_count} open tasks`;
        const facts = [
          row.stale_unattended_count > 0
            ? `${row.stale_unattended_count} ownerless and undated for 30+ days`
            : row.unassigned_no_due_count > 0
              ? `${row.unassigned_no_due_count} ownerless and undated`
              : null,
          row.overdue_count > 0 ? `${row.overdue_count} overdue` : null,
          sprint.sprintStatus,
        ].filter((fact): fact is string => Boolean(fact));
        const body = facts.join(' · ').slice(0, 200);

        const card: ProactiveCardCandidate = {
          id: `project-task:${projectId}`,
          kind: 'project_task',
          title: title.slice(0, 120),
          body,
          priority: this.healthToPriority(health),
          confidence: health === 'blocked' ? 0.9 : health === 'at_risk' ? 0.82 : 0.7,
          sourceTypes: [providerType],
          sources: [
            {
              type: provider,
              id: projectId,
              title: projectName,
            },
          ],
          cta: {
            label: 'View project',
            targetType: 'task',
            targetId: projectId,
          },
          clickTarget: {
            targetType: 'task',
            targetId: projectId,
            prompt: `Show me open tasks and blockers for ${projectName} in ${row.provider_type} project ID ${projectId}.`,
          },
          richContent: {
            projectTask: {
              projectId,
              projectName,
              provider,
              health,
              sprintStatus: sprint.sprintStatus,
              sprintDetail: sprint.sprintDetail,
              topBlocker: topBlocker
                ? {
                    id: topBlocker.id,
                    title: topBlocker.title,
                    description: topBlocker.description || undefined,
                    sourceMeeting: sourceMeeting ?? undefined,
                  }
                : undefined,
              overdueCount: row.overdue_count,
              openTaskCount: row.open_count,
              noDueCount: row.no_due_count,
              unassignedCount: row.unassigned_count,
              unattendedCount: row.unassigned_no_due_count,
              staleUnattendedCount: row.stale_unattended_count,
            },
          },
          score: health === 'blocked' ? 98 : health === 'at_risk' ? 88 : 36,
        };

        return { card, health, overdueCount: row.overdue_count };
      }),
    );

    const healthOrder: Record<ProjectHealthSignal, number> = {
      blocked: 0,
      at_risk: 1,
      on_track: 2,
    };

    return cards
      .filter((entry) => entry.health !== 'on_track')
      .sort((a, b) => {
        const healthDiff = healthOrder[a.health] - healthOrder[b.health];
        if (healthDiff !== 0) return healthDiff;
        return b.overdueCount - a.overdueCount;
      })
      .slice(0, MAX_PROJECT_TASK_CARDS)
      .map((entry) => entry.card);
  }

  private pickTopBlockerForProject(input: {
    blockers: BlockerRecord[];
    projectId: string;
    projectName: string;
    projectTaskIds: Set<string>;
    projectTaskKeys: Set<string>;
  }): BlockerRecord | null {
    const normalizedProjectName = input.projectName.toLowerCase();
    const matches = input.blockers.filter((blocker) => {
      if (blocker.sourceId && input.projectTaskIds.has(blocker.sourceId)) return true;
      const haystack = [
        blocker.title,
        blocker.description,
        blocker.sourceTitle ?? '',
        blocker.sourceType ?? '',
      ]
        .join(' ')
        .toLowerCase();
      if (haystack.includes(normalizedProjectName)) return true;
      for (const key of input.projectTaskKeys) {
        if (key.length > 2 && haystack.includes(key)) return true;
      }
      return false;
    });

    if (matches.length === 0) return null;

    const severityRank: Record<string, number> = {
      urgent: 4,
      high: 3,
      med: 2,
      medium: 2,
      low: 1,
    };

    return [...matches].sort(
      (a, b) =>
        (severityRank[b.severity?.toLowerCase() ?? ''] ?? 0) -
        (severityRank[a.severity?.toLowerCase() ?? ''] ?? 0),
    )[0];
  }

  private computeProjectHealth(input: {
    overdueCount: number;
    highPriorityCount: number;
    blockedStateCount: number;
    unattendedCount: number;
    staleUnattendedCount: number;
    topBlocker: BlockerRecord | null;
    daysRemaining: number | null;
    openIssueCount: number;
  }): ProjectHealthSignal {
    const blockerSeverity = input.topBlocker?.severity?.toLowerCase() ?? '';
    const severeBlocker =
      input.topBlocker &&
      (blockerSeverity === 'urgent' || blockerSeverity === 'high' || input.blockedStateCount > 0);

    if (severeBlocker) return 'blocked';

    if (
      input.overdueCount > 0 ||
      input.highPriorityCount >= 3 ||
      input.staleUnattendedCount > 0 ||
      input.unattendedCount >= 5 ||
      (input.daysRemaining !== null && input.daysRemaining <= 2 && input.openIssueCount > 0)
    ) {
      return 'at_risk';
    }

    return 'on_track';
  }

  private healthToPriority(health: ProjectHealthSignal): ProactiveCardPriority {
    if (health === 'blocked') return 'critical';
    if (health === 'at_risk') return 'high';
    return 'normal';
  }

  private buildTaskServiceInternalHeaders(input: {
    organizationId: string;
    userId: string;
  }): Record<string, string> | null {
    const internalKey = this.config.get('INTERNAL_SERVICE_KEY');
    if (!internalKey) return null;

    const now = Date.now();
    const signedContext = signInternalContext(
      {
        userId: input.userId,
        organizationId: input.organizationId,
        requestId: `proactive_deck_${input.organizationId}_${input.userId}_${now}`,
        iat: now,
        exp: now + INTERNAL_CONTEXT_TTL_MS,
      },
      internalKey,
    );

    return {
      'x-internal-service-key': internalKey,
      'x-organization-id': input.organizationId,
      [INTERNAL_CONTEXT_HEADER]: signedContext,
    };
  }

  private async fetchProjectSprintSummary(input: {
    organizationId: string;
    userId: string;
    projectId: string;
    providerType: string;
  }): Promise<ProjectSprintSummary> {
    const taskServiceUrl = this.config.get('TASK_SERVICE_URL') ?? 'http://localhost:3004';
    const headers = this.buildTaskServiceInternalHeaders({
      organizationId: input.organizationId,
      userId: input.userId,
    });
    if (!headers) {
      return {
        sprintStatus: 'Sprint status unavailable',
        sprintDetail: 'Task service is not configured',
        daysRemaining: null,
        openIssueCount: 0,
        inProgressCount: 0,
      };
    }

    try {
      const response = await fetch(
        `${taskServiceUrl}/internal/projects/${encodeURIComponent(input.projectId)}/sprint-summary`,
        {
          headers: {
            ...headers,
            'x-provider-type': input.providerType,
          },
          signal: AbortSignal.timeout(5000),
        },
      );
      if (!response.ok) {
        throw new Error(`Sprint summary failed with status ${response.status}`);
      }
      const payload = (await response.json()) as {
        sprintStatus: string;
        sprintDetail: string;
        daysRemaining: number;
        openIssueCount: number;
        inProgressCount: number;
      };
      return {
        sprintStatus: payload.sprintStatus,
        sprintDetail: payload.sprintDetail,
        daysRemaining: payload.daysRemaining,
        openIssueCount: payload.openIssueCount,
        inProgressCount: payload.inProgressCount,
      };
    } catch (error) {
      this.logger.debug(
        `Project sprint summary unavailable for ${input.projectId}: ${
          error instanceof Error ? error.message : 'Unknown'
        }`,
      );
      const fallbackStatus =
        input.providerType === 'JIRA' ? 'Active sprint' : 'Sprint status unavailable';
      return {
        sprintStatus: fallbackStatus,
        sprintDetail:
          input.providerType === 'JIRA'
            ? 'Sprint details unavailable for Jira'
            : 'Could not load sprint data from Linear',
        daysRemaining: null,
        openIssueCount: 0,
        inProgressCount: 0,
      };
    }
  }

  private async buildSlackCandidates(input: {
    userId: string;
    organizationId: string;
  }): Promise<ProactiveCardCandidate[]> {
    const suggestions = await this.drizzle.db
      .select()
      .from(slackSuggestions)
      .where(
        and(
          eq(slackSuggestions.organizationId, input.organizationId),
          eq(slackSuggestions.userId, input.userId),
          eq(slackSuggestions.status, 'pending'),
          gte(slackSuggestions.expiresAt, new Date()),
        ),
      )
      .orderBy(desc(slackSuggestions.relevanceScore), desc(slackSuggestions.createdAt))
      .limit(3);

    return suggestions.map((suggestion) => ({
      id: `slack:${suggestion.id}`,
      kind: 'action',
      title: `Follow up with ${suggestion.recipientName}`,
      body: suggestion.aiReasoning || suggestion.message,
      priority: suggestion.relevanceScore >= 0.8 ? 'high' : 'normal',
      confidence: Math.min(0.92, Math.max(0.58, suggestion.relevanceScore)),
      sourceTypes: ['slack'],
      sources: [
        {
          type: 'slack',
          id: suggestion.id,
          title: suggestion.contextType,
        },
      ],
      cta: {
        label: 'Draft follow-up',
        targetType: 'chat',
        prompt: `Draft the Slack follow-up for ${suggestion.recipientName}: ${suggestion.message}`,
      },
      clickTarget: {
        targetType: 'chat',
        prompt: `Show me why this Slack follow-up matters and draft it: ${suggestion.message}`,
      },
      score: 65 + suggestion.relevanceScore * 20,
    }));
  }

  private async buildIntegrationCandidates(input: {
    organizationId: string;
  }): Promise<ProactiveCardCandidate[]> {
    const [taskConnections, slackConnection, enabledSettings] = await Promise.all([
      this.drizzle.db
        .select()
        .from(taskProviderConnections)
        .where(eq(taskProviderConnections.organizationId, input.organizationId)),
      this.drizzle.db
        .select()
        .from(slackWorkspaces)
        .where(eq(slackWorkspaces.organizationId, input.organizationId))
        .limit(1),
      this.drizzle.db
        .select()
        .from(organizationIntegrationSettings)
        .where(eq(organizationIntegrationSettings.organizationId, input.organizationId)),
    ]);
    const connected = [
      ...taskConnections.map((connection) => connection.providerType),
      ...(slackConnection.length > 0 ? ['slack'] : []),
      ...enabledSettings
        .filter((setting) => setting.enabled)
        .map((setting) => setting.integrationType),
    ];
    const uniqueConnected = [...new Set(connected)].filter(Boolean);
    if (uniqueConnected.length === 0) return [];

    return [
      {
        id: `integration-command:${uniqueConnected.sort().join(':')}`,
        kind: 'command',
        title: 'Use connected tools from home',
        body: `Connected context is available from ${uniqueConnected.slice(0, 3).join(', ')}.`,
        priority: 'low',
        confidence: 0.62,
        sourceTypes: ['integration'],
        sources: uniqueConnected.slice(0, 4).map((provider) => ({
          type: 'integration',
          id: provider,
          title: provider,
        })),
        cta: {
          label: 'Open integrations',
          targetType: 'integration_settings',
        },
        clickTarget: {
          targetType: 'integration_settings',
        },
        score: 34 + uniqueConnected.length,
      },
    ];
  }

  private async buildMcpCandidates(input: {
    organizationId: string;
  }): Promise<ProactiveCardCandidate[]> {
    const [taskConnections, slackConnection] = await Promise.all([
      this.drizzle.db
        .select()
        .from(taskProviderConnections)
        .where(eq(taskProviderConnections.organizationId, input.organizationId))
        .limit(1),
      this.drizzle.db
        .select()
        .from(slackWorkspaces)
        .where(eq(slackWorkspaces.organizationId, input.organizationId))
        .limit(1),
    ]);

    if (taskConnections.length === 0 && slackConnection.length === 0) return [];

    return [
      {
        id: 'mcp-setup:collabute',
        kind: 'command',
        title: 'Connect Collabute MCP to your coding agent',
        body: 'Use org context in Codex, Cursor, Claude, OpenCode, OpenClaw, or Amp with OAuth-backed MCP.',
        priority: 'low',
        confidence: 0.7,
        sourceTypes: ['mcp', 'integration'],
        sources: [
          {
            type: 'mcp',
            id: 'collabute-mcp-docs',
            title: 'Collabute MCP setup guide',
            url: 'https://collabute.ai/docs/integrations/coding-tools',
          },
        ],
        cta: {
          label: 'Show setup',
          targetType: 'mcp_setup',
          prompt:
            'Show me how to connect Collabute MCP to my coding tool using https://collabute.ai/docs/integrations/coding-tools. Tailor it to my connected integrations.',
        },
        clickTarget: {
          targetType: 'mcp_setup',
          prompt:
            'Show me how to connect Collabute MCP to my coding tool using https://collabute.ai/docs/integrations/coding-tools. Tailor it to my connected integrations.',
        },
        score: 32,
      },
    ];
  }

  private fromBriefingAction(
    action: MorningBriefingAction,
    briefing: DailyBriefingResponse,
  ): ProactiveCardCandidate {
    const priority = this.mapBriefingPriority(action.priority);
    const sourceTypes = this.mapSourceTypes(action.sources);
    return {
      id: `briefing:${action.id}`,
      kind: action.actionType === 'respond_decision' ? 'decision' : 'action',
      title: action.title,
      body: action.reason,
      priority,
      confidence: action.confidence,
      sourceTypes,
      sources: action.sources.map((source) => ({ ...source })),
      cta: {
        label: action.cta.label,
        targetType: this.mapBriefingTargetType(action.cta.targetType),
        targetId: action.cta.targetId,
        prompt: action.cta.prompt,
      },
      clickTarget: {
        targetType: this.mapBriefingTargetType(action.cta.targetType),
        targetId: action.cta.targetId,
        prompt: action.cta.prompt ?? `Help me with: ${action.title}`,
      },
      score:
        (priority === 'critical' ? 100 : priority === 'high' ? 82 : 58) +
        (briefing.pendingDecision && action.actionType === 'respond_decision' ? 8 : 0),
    };
  }

  private async rankCards(input: {
    organizationId: string;
    userId: string;
    profile: BriefingProfile;
    candidates: ProactiveCardCandidate[];
    uiLayout?: string;
  }): Promise<ProactiveCard[]> {
    const evidenceBacked = input.candidates.filter((candidate) => candidate.sources.length > 0);
    const deterministic = [...evidenceBacked]
      .sort((a, b) => b.score - a.score || b.confidence - a.confidence)
      .slice(0, MAX_VISIBLE_CARDS);
    if (evidenceBacked.length === 0 || !this.ai.isAvailable()) {
      return deterministic.map((card) => this.stripScore(card));
    }

    const isBento = input.uiLayout === 'bento-grid';
    const schema = getDeckSchema(input.uiLayout);
    const systemContent = isBento
      ? `${getBriefingProfileConfig(input.profile).rankingInstruction} ${BENTO_FORMAT_INSTRUCTION} Build an information-first homepage proactive deck. Choose at most ${MAX_VISIBLE_CARDS} cards. Every card id must be copied from the evidence list. Do not invent facts, sources, ids, integrations, meetings, tasks, or commands.`
      : `${getBriefingProfileConfig(input.profile).rankingInstruction} Build an information-first homepage proactive deck. Choose at most ${MAX_VISIBLE_CARDS} cards. Every card id must be copied from the evidence list. Do not invent facts, sources, ids, integrations, meetings, tasks, or commands.`;

    try {
      const output = await this.ai.generateStructuredOutput({
        model: PROACTIVE_DECK_MODEL,
        schema,
        temperature: 0.1,
        analytics: {
          distinctId: input.userId,
          traceId: `proactive_deck_${input.profile}_${input.organizationId}_${input.userId}_${Date.now()}`,
          groups: { organization: input.organizationId },
          privacyMode: true,
          properties: {
            aiSurface: 'gateway-proactive-deck',
            briefingProfile: input.profile,
            candidateCount: evidenceBacked.length,
            uiLayout: input.uiLayout ?? 'default',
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
                kind: candidate.kind,
                title: candidate.title,
                body: candidate.body,
                priority: candidate.priority,
                confidence: candidate.confidence,
                score: candidate.score,
                sourceTypes: candidate.sourceTypes,
                sources: candidate.sources,
                cta: candidate.cta,
              })),
            ),
          },
        ],
      });

      const byId = new Map(evidenceBacked.map((candidate) => [candidate.id, candidate]));
      const generated = output.cards
        .map((card): ProactiveCardCandidate | null => {
          const candidate = byId.get(card.id);
          if (!candidate) return null;
          return {
            ...candidate,
            title: card.title,
            body: card.body,
            confidence: card.confidence ?? candidate.confidence,
            cta: candidate.cta
              ? {
                  ...candidate.cta,
                  label: card.ctaLabel ?? candidate.cta.label,
                }
              : undefined,
          };
        })
        .filter((card): card is ProactiveCardCandidate => Boolean(card))
        .slice(0, MAX_VISIBLE_CARDS);
      const generatedIds = new Set(generated.map((card) => card.id));
      return [...generated, ...deterministic.filter((card) => !generatedIds.has(card.id))]
        .slice(0, MAX_VISIBLE_CARDS)
        .map((card) => this.stripScore(card));
    } catch (error) {
      this.logger.warn(
        `AI proactive deck ranking failed, using deterministic order: ${String(error)}`,
      );
      return deterministic.map((card) => this.stripScore(card));
    }
  }

  private stripScore(card: ProactiveCardCandidate): ProactiveCard {
    const { score: _score, ...rest } = card;
    return rest;
  }

  private async persistAndReturn(input: {
    organizationId: string;
    userId: string;
    profile: BriefingProfile;
    localDate: string;
    timezone: string;
    slot: ProactiveDeckSlot;
    sourceHash: string;
    cards: ProactiveCard[];
    projectTaskCards: ProactiveCard[];
  }): Promise<ProactiveDeckResponse> {
    const generatedAt = new Date();
    const expiresAt = new Date(generatedAt.getTime() + 24 * 60 * 60 * 1000);
    const [featuredCard, ...cards] = input.cards;
    const [record] = await this.drizzle.db
      .insert(proactiveDecks)
      .values({
        organizationId: input.organizationId,
        userId: input.userId,
        profile: input.profile,
        localDate: input.localDate,
        timezone: input.timezone,
        slot: input.slot,
        sourceHash: input.sourceHash,
        featuredCard: featuredCard ?? null,
        cards,
        projectTaskCards: input.projectTaskCards,
        generatedAt,
        expiresAt,
      })
      .onConflictDoUpdate({
        target: [
          proactiveDecks.organizationId,
          proactiveDecks.userId,
          proactiveDecks.profile,
          proactiveDecks.localDate,
          proactiveDecks.slot,
        ],
        set: {
          timezone: input.timezone,
          sourceHash: input.sourceHash,
          featuredCard: featuredCard ?? null,
          cards,
          projectTaskCards: input.projectTaskCards,
          generatedAt,
          expiresAt,
          updatedAt: generatedAt,
        },
      })
      .returning();
    return this.toResponse(record, 'generated');
  }

  private async getCached(input: {
    organizationId: string;
    userId: string;
    profile: BriefingProfile;
    localDate: string;
    slot: ProactiveDeckSlot;
  }) {
    const [existing] = await this.drizzle.db
      .select()
      .from(proactiveDecks)
      .where(
        and(
          eq(proactiveDecks.organizationId, input.organizationId),
          eq(proactiveDecks.userId, input.userId),
          eq(proactiveDecks.profile, input.profile),
          eq(proactiveDecks.localDate, input.localDate),
          eq(proactiveDecks.slot, input.slot),
        ),
      )
      .limit(1);
    return existing;
  }

  private toResponse(
    record: typeof proactiveDecks.$inferSelect,
    freshness: 'cached' | 'generated' | 'stale',
  ): ProactiveDeckResponse {
    const profile = record.profile as BriefingProfile;
    const profileConfig = getBriefingProfileConfig(profile);
    return {
      id: record.id,
      profile,
      profileLabel: profileConfig.label,
      localDate: record.localDate,
      timezone: record.timezone,
      slot: record.slot,
      generatedAt: record.generatedAt.toISOString(),
      freshness,
      featuredCard: record.featuredCard ?? null,
      cards: record.cards,
      projectTaskCards: record.projectTaskCards ?? [],
    };
  }

  private async buildSourceHash(organizationId: string, userId: string): Promise<string> {
    const result = await this.drizzle.db.execute<{
      calendar_max: Date | null;
      task_max: Date | null;
      slack_max: Date | null;
      integration_max: Date | null;
      calendar_count: number;
      task_count: number;
      slack_count: number;
      integration_count: number;
    }>(sql`
      SELECT
        (SELECT max(updated_at) FROM calendar_events WHERE organization_id = ${organizationId} AND user_id = ${userId}) AS calendar_max,
        (SELECT count(*)::int FROM calendar_events WHERE organization_id = ${organizationId} AND user_id = ${userId} AND start_time >= now() AND start_time <= now() + interval '24 hours') AS calendar_count,
        (SELECT max(updated_at) FROM external_tasks WHERE organization_id = ${organizationId}) AS task_max,
        (SELECT count(*)::int FROM external_tasks WHERE organization_id = ${organizationId} AND status NOT IN ('DONE', 'CANCELLED')) AS task_count,
        (SELECT max(created_at) FROM slack_suggestions WHERE organization_id = ${organizationId} AND user_id = ${userId} AND status = 'pending') AS slack_max,
        (SELECT count(*)::int FROM slack_suggestions WHERE organization_id = ${organizationId} AND user_id = ${userId} AND status = 'pending' AND expires_at >= now()) AS slack_count,
        (SELECT max(updated_at) FROM task_provider_connections WHERE organization_id = ${organizationId}) AS integration_max,
        (SELECT count(*)::int FROM task_provider_connections WHERE organization_id = ${organizationId}) AS integration_count
    `);
    const row = result.rows[0];
    return createHash('sha256')
      .update(JSON.stringify({ version: PROACTIVE_DECK_SIGNAL_VERSION, signals: row ?? {} }))
      .digest('hex');
  }

  private async resolveTimezone(
    organizationId: string,
    userId: string,
    explicitTimezone?: string | null,
  ): Promise<string> {
    if (explicitTimezone) return this.normalizeTimezone(explicitTimezone);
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

  private slotForMinute(minute: number): ProactiveDeckSlot {
    if (minute < SLOT_WINDOWS.afternoon.start) return 'morning';
    if (minute < SLOT_WINDOWS.night.start) return 'afternoon';
    return 'night';
  }

  private dueSlotForMinute(minute: number): ProactiveDeckSlot | null {
    return (
      (
        Object.entries(SLOT_WINDOWS) as Array<[ProactiveDeckSlot, { start: number; end: number }]>
      ).find(([, window]) => minute >= window.start && minute <= window.end)?.[0] ?? null
    );
  }

  private mapBriefingPriority(priority: MorningBriefingAction['priority']): ProactiveCardPriority {
    if (priority === 'urgent') return 'critical';
    if (priority === 'high') return 'high';
    return 'normal';
  }

  private mapBriefingTargetType(
    targetType: MorningBriefingAction['cta']['targetType'],
  ): ProactiveCard['clickTarget']['targetType'] {
    return targetType === 'decision' ? 'chat' : targetType;
  }

  private mapSourceTypes(sources: MorningBriefingAction['sources']): ProactiveCardSourceType[] {
    const mapped = sources.map((source): ProactiveCardSourceType => {
      const type = source.type;
      if (type === 'meeting') return 'meeting';
      if (type === 'task') {
        return source.url && /(?:atlassian\.net|\/jira\/)/i.test(source.url) ? 'jira' : 'linear';
      }
      if (type === 'blocker') return 'mcp';
      if (type === 'decision') return 'memory';
      if (type === 'topic') return 'memory';
      return 'memory';
    });
    return [...new Set(mapped)];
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
}
