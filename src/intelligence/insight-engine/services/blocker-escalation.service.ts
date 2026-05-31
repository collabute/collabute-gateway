import { createId } from '@paralleldrive/cuid2';
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import { slackWorkspaces, taskProviderConnections } from '@/database/schema';
import { RedisService } from '@/core/redis/redis.service';
import { resolveBriefingProfile, type BriefingProfile } from '@/core/common/briefing-profiles';
import { MorningBriefingService } from './morning-briefing.service';
import type {
  BlockerEscalationPrepareResponse,
  BlockerEscalationSlackDraftRequest,
  BlockerEscalationSlackDraftResponse,
  BlockerEscalationTaskPreview,
} from '../insight-engine.types';

const BLOCKER_ESCALATION_SESSION_PREFIX = 'blocker-escalation:';
const BLOCKER_ESCALATION_SESSION_TTL_SECONDS = 30 * 60;

const PrepareBodySchema = z.object({
  blockerId: z.string().min(1),
  projectId: z.string().min(1),
  provider: z.enum(['linear', 'jira']),
});

interface BlockerEscalationSession {
  sessionId: string;
  organizationId: string;
  userId: string;
  blockerId: string;
  projectId: string;
  provider: 'linear' | 'jira';
  pendingId?: string;
  blockerTitle: string;
  meetingTitle?: string;
}

@Injectable()
export class BlockerEscalationService {
  private readonly logger = new Logger(BlockerEscalationService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly morningBriefing: MorningBriefingService,
    private readonly redis: RedisService,
    private readonly config: ConfigService,
  ) {}

  async prepare(input: {
    userId: string;
    userEmail: string;
    userName?: string | null;
    organizationId: string;
    organizationName?: string | null;
    jobTitle?: string | null;
    membershipRole?: string | null;
    body: unknown;
  }): Promise<BlockerEscalationPrepareResponse> {
    const parsed = PrepareBodySchema.safeParse(input.body);
    if (!parsed.success) {
      throw new BadRequestException(
        parsed.error.issues.map((issue) => issue.message).join('; '),
      );
    }

    const profile = this.resolveProfile(input.jobTitle, input.membershipRole);
    const blockers = await this.morningBriefing.getActiveBlockersForOrganization(
      input.organizationId,
      profile,
    );
    const blocker = blockers.find((entry) => entry.id === parsed.data.blockerId);
    if (!blocker) {
      throw new NotFoundException('Blocker not found');
    }

    const sourceMeeting = await this.morningBriefing.resolveBlockerSourceMeeting(
      input.organizationId,
      blocker,
    );

    const integrations = await this.getIntegrationStatus(
      input.organizationId,
      parsed.data.provider,
    );

    const sessionId = createId();
    const session: BlockerEscalationSession = {
      sessionId,
      organizationId: input.organizationId,
      userId: input.userId,
      blockerId: blocker.id,
      projectId: parsed.data.projectId,
      provider: parsed.data.provider,
      blockerTitle: blocker.title,
      meetingTitle: sourceMeeting?.title,
    };

    let meetingContext: BlockerEscalationPrepareResponse['meetingContext'];
    let taskPreview: BlockerEscalationTaskPreview = {
      type: 'task_preview',
      action: 'create',
      pendingId: '',
      task: { title: blocker.title },
      requiresConfirmation: true,
      error: integrations.taskProvider === 'missing' ? 'Task provider not connected' : undefined,
    };

    if (integrations.taskProvider === 'connected') {
      const meetingResult = await this.callMeetingServicePrepare({
        userId: input.userId,
        userEmail: input.userEmail,
        userName: input.userName,
        organizationId: input.organizationId,
        organizationName: input.organizationName,
        blockerId: blocker.id,
        blockerTitle: blocker.title,
        blockerDescription: blocker.description,
        meetingId: sourceMeeting?.id,
        meetingTitle: sourceMeeting?.title,
        meetingDateLabel: sourceMeeting?.dateLabel,
        projectId: parsed.data.projectId,
        provider: parsed.data.provider,
      });

      meetingContext = this.normalizeMeetingContext(meetingResult.meetingContext);
      taskPreview = this.normalizeTaskPreview(meetingResult.taskPreview, blocker.title);
      if (taskPreview.pendingId) {
        session.pendingId = taskPreview.pendingId;
      }
    }

    await this.redis.setJSON(
      `${BLOCKER_ESCALATION_SESSION_PREFIX}${sessionId}`,
      session,
      BLOCKER_ESCALATION_SESSION_TTL_SECONDS,
    );

    return {
      sessionId,
      integrations,
      meetingContext,
      taskPreview,
    };
  }

  async createSlackDraft(input: {
    userId: string;
    organizationId: string;
    sessionId: string;
    body: BlockerEscalationSlackDraftRequest;
  }): Promise<BlockerEscalationSlackDraftResponse> {
    const session = await this.getSession(input.sessionId);
    if (!session || session.organizationId !== input.organizationId || session.userId !== input.userId) {
      throw new NotFoundException('Escalation session not found');
    }

    const slackConnected = await this.isSlackConnected(input.organizationId);
    if (!slackConnected) {
      throw new BadRequestException('Slack is not connected');
    }

    const communicationServiceUrl =
      this.config.get('COMMUNICATION_SERVICE_URL') ?? 'http://localhost:3003';
    const internalKey = this.config.get('INTERNAL_SERVICE_KEY');
    if (!internalKey) {
      throw new BadRequestException('Internal service key not configured');
    }

    const response = await fetch(
      `${communicationServiceUrl}/internal/slack/suggestions/blocker-ticket`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-internal-service-key': internalKey,
          'x-organization-id': input.organizationId,
        },
        body: JSON.stringify({
          userId: input.userId,
          sessionId: input.sessionId,
          ticketKey: input.body.ticketKey,
          ticketUrl: input.body.ticketUrl,
          ticketTitle: input.body.ticketTitle,
          blockerTitle: input.body.blockerTitle || session.blockerTitle,
          meetingTitle: input.body.meetingTitle ?? session.meetingTitle,
        }),
      },
    );

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      this.logger.error(`Slack draft creation failed: ${response.status} ${text}`);
      throw new BadRequestException('Failed to create Slack draft');
    }

    const payload = (await response.json()) as BlockerEscalationSlackDraftResponse;
    return payload;
  }

  private async getSession(sessionId: string): Promise<BlockerEscalationSession | null> {
    return this.redis.getJSON<BlockerEscalationSession>(
      `${BLOCKER_ESCALATION_SESSION_PREFIX}${sessionId}`,
    );
  }

  private resolveProfile(
    jobTitle?: string | null,
    membershipRole?: string | null,
  ): BriefingProfile {
    return resolveBriefingProfile({
      jobTitle,
      membershipRole,
    }) ?? 'pm';
  }

  private async getIntegrationStatus(
    organizationId: string,
    provider: 'linear' | 'jira',
  ): Promise<BlockerEscalationPrepareResponse['integrations']> {
    const providerType = provider === 'jira' ? 'JIRA' : 'LINEAR';
    const [taskConnection, slackConnection] = await Promise.all([
      this.drizzle.db
        .select({ id: taskProviderConnections.id })
        .from(taskProviderConnections)
        .where(
          and(
            eq(taskProviderConnections.organizationId, organizationId),
            eq(taskProviderConnections.providerType, providerType),
          ),
        )
        .limit(1),
      this.drizzle.db
        .select({ id: slackWorkspaces.id })
        .from(slackWorkspaces)
        .where(eq(slackWorkspaces.organizationId, organizationId))
        .limit(1),
    ]);

    return {
      taskProvider: taskConnection.length > 0 ? 'connected' : 'missing',
      slack: slackConnection.length > 0 ? 'connected' : 'missing',
    };
  }

  private async isSlackConnected(organizationId: string): Promise<boolean> {
    const rows = await this.drizzle.db
      .select({ id: slackWorkspaces.id })
      .from(slackWorkspaces)
      .where(eq(slackWorkspaces.organizationId, organizationId))
      .limit(1);
    return rows.length > 0;
  }

  private async callMeetingServicePrepare(input: {
    userId: string;
    userEmail: string;
    userName?: string | null;
    organizationId: string;
    organizationName?: string | null;
    blockerId: string;
    blockerTitle: string;
    blockerDescription?: string;
    meetingId?: string;
    meetingTitle?: string;
    meetingDateLabel?: string;
    projectId: string;
    provider: 'linear' | 'jira';
  }): Promise<{
    meetingContext?: BlockerEscalationPrepareResponse['meetingContext'];
    taskPreview: Record<string, unknown>;
  }> {
    const meetingServiceUrl = this.config.get('MEETING_SERVICE_URL') ?? 'http://localhost:3001';
    const internalKey = this.config.get('INTERNAL_SERVICE_KEY');
    if (!internalKey) {
      return {
        taskPreview: {
          type: 'task_preview',
          action: 'create',
          pendingId: '',
          task: { title: input.blockerTitle },
          requiresConfirmation: true,
          error: 'Internal service key not configured',
        },
      };
    }

    const response = await fetch(`${meetingServiceUrl}/internal/blocker-escalation/prepare`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-internal-service-key': internalKey,
      },
      body: JSON.stringify(input),
    });

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      this.logger.error(`Meeting prepare failed: ${response.status} ${text}`);
      return {
        taskPreview: {
          type: 'task_preview',
          action: 'create',
          pendingId: '',
          task: { title: input.blockerTitle },
          requiresConfirmation: true,
          error: 'Failed to prepare ticket draft',
        },
      };
    }

    return (await response.json()) as {
      meetingContext?: BlockerEscalationPrepareResponse['meetingContext'];
      taskPreview: Record<string, unknown>;
    };
  }

  private normalizeMeetingContext(
    value: unknown,
  ): BlockerEscalationPrepareResponse['meetingContext'] | undefined {
    if (!value || typeof value !== 'object') return undefined;
    const record = value as Record<string, unknown>;
    if (typeof record.id !== 'string' || typeof record.title !== 'string') return undefined;
    const snippets = Array.isArray(record.snippets)
      ? record.snippets.filter((item): item is string => typeof item === 'string')
      : [];
    return {
      id: record.id,
      title: record.title,
      dateLabel: typeof record.dateLabel === 'string' ? record.dateLabel : undefined,
      snippets,
    };
  }

  private normalizeTaskPreview(
    value: unknown,
    fallbackTitle: string,
  ): BlockerEscalationTaskPreview {
    if (!value || typeof value !== 'object') {
      return {
        type: 'task_preview',
        action: 'create',
        pendingId: '',
        task: { title: fallbackTitle },
        requiresConfirmation: true,
        error: 'Invalid task preview',
      };
    }

    const record = value as Record<string, unknown>;
    const task =
      record.task && typeof record.task === 'object'
        ? (record.task as BlockerEscalationTaskPreview['task'])
        : { title: fallbackTitle };

    return {
      type: 'task_preview',
      action: 'create',
      pendingId: typeof record.pendingId === 'string' ? record.pendingId : '',
      task,
      requiresConfirmation: record.requiresConfirmation !== false,
      error: typeof record.error === 'string' ? record.error : undefined,
    };
  }
}
