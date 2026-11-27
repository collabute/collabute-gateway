import { ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import {
  externalTasks,
  implementationRuns,
  meetingDetectedActions,
  meetingShareEvents,
  meetings,
  schedules,
  slackSuggestions,
  teamsSuggestions,
  transcriptionSegments,
  transcriptions,
  type ImplementationRun,
  type MeetingShareChannel,
} from '@/database/schema';
import { PULL_REQUEST_FRESH_MS } from '@/implementation/pull-request-snapshot';
import { PullRequestTrackerService } from '@/implementation/pull-request-tracker.service';
import type { RequestUser } from '@/identity/session/types';
import { contextDecisions } from '@/database/schema/context-memory';
import { buildMeetingAccessCondition } from '@/intelligence/retrieval/meeting-access-condition';
import {
  assembleMeetingTrail,
  type TrailActionInput,
  type TrailDecisionInput,
  type TrailMessageInput,
  type TrailRunInput,
  type TrailTicketInput,
} from './meeting-trail.assembler';
import {
  clipQuote,
  decisionFromRecord,
  readString,
  recipientLabel,
  slackMessageUrl,
} from './meeting-trail.sources';
import type { MeetingTrailResponse } from './meeting-trail.types';
import { meetingShareLinksReadModel } from './meeting-share-links.read-model';
import { taskSuggestionsReadModel } from './task-suggestions.read-model';

/** Opening a meeting shouldn't wait on GitHub for longer than this. */
const PULL_REQUEST_REFRESH_BUDGET_MS = 2_500;
/** Proactive messages and shares listed per channel. */
const MESSAGE_LIMIT = 50;

const SHARE_FALLBACK_TARGET: Record<MeetingShareChannel, string> = {
  slack: 'Slack',
  teams: 'Teams',
  email: 'Email',
  link: 'Link',
};

interface TrailRequest {
  meetingId: string;
  organizationId: string;
  user: RequestUser;
}

/**
 * Reads everything that came out of a meeting and hands it to the assembler.
 * Nothing here is stored as a trail: each source stays the source of truth.
 */
@Injectable()
export class MeetingTrailService {
  private readonly logger = new Logger(MeetingTrailService.name);
  /** Overridable in tests. */
  refreshBudgetMs = PULL_REQUEST_REFRESH_BUDGET_MS;

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly pullRequests: PullRequestTrackerService,
  ) {}

  async getTrail(request: TrailRequest): Promise<MeetingTrailResponse> {
    await this.assertMeetingAccess(request);
    const { meetingId, organizationId } = request;
    const now = new Date();

    const [decisions, suggestions, actions, tickets, meetingMessages, meetingSchedules] =
      await Promise.all([
        this.loadDecisions(organizationId, meetingId),
        this.loadSuggestions(organizationId, meetingId),
        this.loadActions(organizationId, meetingId),
        this.loadTickets(organizationId, meetingId),
        this.loadMeetingMessages(organizationId, meetingId),
        this.loadSchedules(organizationId, meetingId),
      ]);

    const segmentIds = [
      ...decisions.items.map((item) => item.segmentId),
      ...suggestions.map((item) => item.segmentId),
      ...actions.map((item) => item.segmentId),
      ...tickets.map((item) => item.sourceSegmentId),
    ];
    const [runs, speakers] = await Promise.all([
      this.loadRuns(organizationId, tickets, now),
      this.loadSpeakers(meetingId, segmentIds),
    ]);

    return assembleMeetingTrail({
      meetingId,
      decisions: decisions.items,
      decisionsAvailable: decisions.available,
      suggestions,
      actions,
      tickets,
      runs,
      meetingMessages,
      schedules: meetingSchedules,
      speakers,
      now,
    });
  }

  /** Same rule as the rest of the gateway: tenant-local meeting visibility. */
  private async assertMeetingAccess({ meetingId, organizationId, user }: TrailRequest) {
    const [meeting] = await this.drizzle.db
      .select({
        id: meetings.id,
        accessible: buildMeetingAccessCondition({ userId: user.id, organizationId }),
      })
      .from(meetings)
      .where(and(eq(meetings.id, meetingId), eq(meetings.organizationId, organizationId)))
      .limit(1);

    if (!meeting) {
      throw new NotFoundException({ code: 'MEETING_NOT_FOUND', message: 'Meeting not found' });
    }
    if (!meeting.accessible) {
      throw new ForbiddenException({
        code: 'MEETING_ACCESS_DENIED',
        message: 'You do not have access to this meeting.',
      });
    }
  }

  /**
   * Decisions extracted for this meeting. When the read fails the trail still
   * loads, and says decisions may be missing.
   */
  private async loadDecisions(
    organizationId: string,
    meetingId: string,
  ): Promise<{ items: TrailDecisionInput[]; available: boolean }> {
    try {
      const rows = await this.drizzle.db
        .select({
          id: contextDecisions.id,
          title: contextDecisions.title,
          sourceQuote: contextDecisions.sourceQuote,
          sourceSegmentId: contextDecisions.sourceSegmentId,
          sourceStartTime: contextDecisions.sourceStartTime,
        })
        .from(contextDecisions)
        .where(
          and(
            eq(contextDecisions.organizationId, organizationId),
            eq(contextDecisions.sourceId, meetingId),
          ),
        )
        .orderBy(sql`${contextDecisions.sourceStartTime} nulls last`);
      const items = rows
        .map((row) => decisionFromRecord({ ...row }))
        .filter((item): item is TrailDecisionInput => item !== null);
      return { items, available: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'query failed';
      this.logger.warn(`Could not load decisions for meeting ${meetingId}: ${message}`);
      return { items: [], available: false };
    }
  }

  private async loadSuggestions(organizationId: string, meetingId: string) {
    const rows = await this.drizzle.db
      .select({
        id: taskSuggestionsReadModel.id,
        title: taskSuggestionsReadModel.title,
        quote: taskSuggestionsReadModel.sourceContext,
        segmentId: taskSuggestionsReadModel.sourceSegmentId,
        startTime: taskSuggestionsReadModel.sourceStartTime,
      })
      .from(taskSuggestionsReadModel)
      .where(
        and(
          eq(taskSuggestionsReadModel.organizationId, organizationId),
          eq(taskSuggestionsReadModel.sourceMeetingId, meetingId),
        ),
      );
    return rows.map((row) => ({ ...row, quote: clipQuote(row.quote) }));
  }

  private async loadActions(organizationId: string, meetingId: string) {
    const rows = await this.drizzle.db
      .select({
        id: meetingDetectedActions.id,
        kind: meetingDetectedActions.kind,
        proposal: meetingDetectedActions.proposal,
        spanQuote: meetingDetectedActions.spanQuote,
        spanSegmentId: meetingDetectedActions.spanSegmentId,
        spanStartTime: meetingDetectedActions.spanStartTime,
        result: meetingDetectedActions.result,
        executedAt: meetingDetectedActions.executedAt,
      })
      .from(meetingDetectedActions)
      .where(
        and(
          eq(meetingDetectedActions.organizationId, organizationId),
          eq(meetingDetectedActions.meetingId, meetingId),
        ),
      );

    return rows.map(
      (row): TrailActionInput => ({
        id: row.id,
        kind: row.kind,
        title: row.proposal.title,
        quote: clipQuote(row.spanQuote),
        segmentId: row.spanSegmentId,
        startTime: row.spanStartTime,
        executedAt: row.executedAt,
        result: row.result && {
          channel: row.result.channel ?? null,
          messageUrl:
            row.result.messageUrl ??
            (row.result.channel === 'slack'
              ? slackMessageUrl(row.result.channelId, row.result.messageTs)
              : null),
          scheduleId: row.result.scheduleId ?? null,
          target: row.result.messageTarget ?? null,
        },
      }),
    );
  }

  private async loadTickets(organizationId: string, meetingId: string) {
    const rows = await this.drizzle.db
      .select({
        id: externalTasks.id,
        externalId: externalTasks.externalId,
        key: externalTasks.externalKey,
        title: externalTasks.title,
        url: externalTasks.externalUrl,
        provider: externalTasks.providerType,
        status: externalTasks.status,
        assignee: externalTasks.assigneeName,
        createdAt: externalTasks.createdAt,
        sourceSuggestionId: externalTasks.sourceSuggestionId,
        sourceActionId: externalTasks.sourceActionId,
        sourceSegmentId: externalTasks.sourceSegmentId,
        sourceStartTime: externalTasks.sourceStartTime,
      })
      .from(externalTasks)
      .where(
        and(
          eq(externalTasks.organizationId, organizationId),
          eq(externalTasks.sourceMeetingId, meetingId),
        ),
      );
    return rows.map((row): TrailTicketInput => ({ ...row, url: row.url || null }));
  }

  /**
   * Runs launched for this meeting's tickets, with pull requests brought up to
   * date. A slow GitHub leaves the stored snapshot; the refresh still finishes
   * in the background and the next load picks it up.
   */
  private async loadRuns(
    organizationId: string,
    tickets: TrailTicketInput[],
    now: Date,
  ): Promise<TrailRunInput[]> {
    // Runs were launched with whichever id the caller had at hand.
    const refs = [...new Set(tickets.flatMap((t) => [t.id, t.externalId, t.key]).filter(Boolean))];
    if (refs.length === 0) return [];

    const stored = await this.drizzle.db
      .select()
      .from(implementationRuns)
      .where(
        and(
          eq(implementationRuns.organizationId, organizationId),
          inArray(implementationRuns.taskId, refs),
        ),
      );
    const runs = await this.withFreshPullRequests(stored, now);
    return runs.map(
      (run): TrailRunInput => ({
        id: run.id,
        taskRef: run.taskId,
        provider: run.provider,
        status: run.status,
        branch: run.branch,
        agentUrl: run.agentUrl,
        repoFullName: run.repoFullName,
        createdAt: run.createdAt,
        prUrl: run.prUrl,
        prNumber: run.prNumber,
        prState: run.prState,
        prMergedAt: run.prMergedAt,
        prAdditions: run.prAdditions,
        prDeletions: run.prDeletions,
        prChangedFiles: run.prChangedFiles,
      }),
    );
  }

  private async withFreshPullRequests(
    runs: ImplementationRun[],
    now: Date,
  ): Promise<ImplementationRun[]> {
    if (!runs.some((run) => run.prUrl)) return runs;

    let timer: NodeJS.Timeout | undefined;
    const budget = new Promise<ImplementationRun[]>((resolve) => {
      timer = setTimeout(() => resolve(runs), this.refreshBudgetMs);
    });
    const refresh = this.pullRequests
      .refreshRuns(runs, PULL_REQUEST_FRESH_MS, now)
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : 'refresh failed';
        this.logger.warn(`Pull request refresh failed: ${message}`);
        return runs;
      });
    try {
      return await Promise.race([refresh, budget]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Notes that someone sent the meeting somewhere the server can't see, such
   * as a Gmail draft opened from the app. Slack and Teams shares are
   * recorded by communication-service when they're sent.
   */
  async recordShareEvent(
    request: TrailRequest & { channel: 'email'; target: string },
  ): Promise<void> {
    await this.assertMeetingAccess(request);
    await this.insertEmailShares({
      meetingId: request.meetingId,
      organizationId: request.organizationId,
      userId: request.user.id,
      recipients: [{ address: request.target }],
    });
  }

  /** One "Sent on Email" trail entry per recipient. Callers check access first. */
  async insertEmailShares(input: {
    meetingId: string;
    organizationId: string;
    userId: string;
    /** Each address, with the provider's message id when there is one. */
    recipients: { address: string; externalRef?: string | null }[];
  }): Promise<void> {
    if (input.recipients.length === 0) return;
    await this.drizzle.db.insert(meetingShareEvents).values(
      input.recipients.map((recipient) => ({
        meetingId: input.meetingId,
        organizationId: input.organizationId,
        sharedByUserId: input.userId,
        channel: 'email' as const,
        targetLabel: recipient.address.trim(),
        externalRef: recipient.externalRef ?? null,
      })),
    );
  }

  /** Proactive follow-ups, summaries people shared, and share links they made. */
  private async loadMeetingMessages(
    organizationId: string,
    meetingId: string,
  ): Promise<TrailMessageInput[]> {
    const sentAbout = (table: typeof slackSuggestions | typeof teamsSuggestions) =>
      this.drizzle.db
        .select({
          recipientName: table.recipientName,
          recipientType: table.recipientType,
          metadata: table.metadata,
          createdAt: table.createdAt,
          actedAt: table.actedAt,
        })
        .from(table)
        .where(
          and(
            eq(table.organizationId, organizationId),
            eq(table.contextType, 'meeting'),
            eq(table.contextId, meetingId),
            eq(table.status, 'sent'),
          ),
        )
        .orderBy(desc(table.actedAt))
        .limit(MESSAGE_LIMIT);

    const [slack, teams, shares, links] = await Promise.all([
      sentAbout(slackSuggestions),
      sentAbout(teamsSuggestions),
      this.drizzle.db
        .select({
          channel: meetingShareEvents.channel,
          targetLabel: meetingShareEvents.targetLabel,
          url: meetingShareEvents.url,
          createdAt: meetingShareEvents.createdAt,
        })
        .from(meetingShareEvents)
        .where(
          and(
            eq(meetingShareEvents.organizationId, organizationId),
            eq(meetingShareEvents.meetingId, meetingId),
            inArray(meetingShareEvents.channel, ['slack', 'teams', 'email']),
          ),
        )
        .orderBy(desc(meetingShareEvents.createdAt))
        .limit(MESSAGE_LIMIT),
      this.drizzle.db
        .select({
          accessMode: meetingShareLinksReadModel.accessMode,
          createdAt: meetingShareLinksReadModel.createdAt,
        })
        .from(meetingShareLinksReadModel)
        .where(
          and(
            eq(meetingShareLinksReadModel.organizationId, organizationId),
            eq(meetingShareLinksReadModel.meetingId, meetingId),
          ),
        )
        .orderBy(desc(meetingShareLinksReadModel.createdAt))
        .limit(MESSAGE_LIMIT),
    ]);

    return [
      ...slack.map(
        (row): TrailMessageInput => ({
          channel: 'slack',
          target: recipientLabel(row.recipientName, row.recipientType),
          url: slackMessageUrl(
            readString(row.metadata, 'originChannelId'),
            readString(row.metadata, 'originMessageTs'),
          ),
          at: row.actedAt ?? row.createdAt,
        }),
      ),
      ...teams.map(
        (row): TrailMessageInput => ({
          channel: 'teams',
          target: recipientLabel(row.recipientName, row.recipientType),
          url: null,
          at: row.actedAt ?? row.createdAt,
        }),
      ),
      ...shares.map(
        (row): TrailMessageInput => ({
          channel: row.channel,
          target: row.targetLabel?.trim() || SHARE_FALLBACK_TARGET[row.channel],
          url: row.url,
          at: row.createdAt,
        }),
      ),
      ...links.map(
        (row): TrailMessageInput => ({
          channel: 'link',
          target: row.accessMode === 'public' ? 'Public link' : 'Private link',
          url: null,
          at: row.createdAt,
        }),
      ),
    ];
  }

  private async loadSchedules(organizationId: string, meetingId: string) {
    return this.drizzle.db
      .select({ id: schedules.id, name: schedules.name, createdAt: schedules.createdAt })
      .from(schedules)
      .where(
        and(eq(schedules.organizationId, organizationId), eq(schedules.sourceMeetingId, meetingId)),
      );
  }

  /** Speaker names for the segments the trail quotes, from this meeting only. */
  private async loadSpeakers(
    meetingId: string,
    segmentIds: Array<string | null>,
  ): Promise<Map<string, string>> {
    const ids = [...new Set(segmentIds.filter((id): id is string => Boolean(id)))];
    if (ids.length === 0) return new Map();

    const rows = await this.drizzle.db
      .select({
        id: transcriptionSegments.id,
        name: transcriptionSegments.speakerDisplayName,
      })
      .from(transcriptionSegments)
      .innerJoin(transcriptions, eq(transcriptions.id, transcriptionSegments.transcriptionId))
      .where(and(eq(transcriptions.meetingId, meetingId), inArray(transcriptionSegments.id, ids)));

    const speakers = new Map<string, string>();
    for (const row of rows) {
      const name = row.name?.trim();
      if (name) speakers.set(row.id, name);
    }
    return speakers;
  }
}
