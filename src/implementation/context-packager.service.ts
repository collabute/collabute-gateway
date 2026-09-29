import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { and, asc, eq, or } from 'drizzle-orm';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import {
  externalTasks,
  meetings,
  meetingSearchChunks,
  meetingSummaries,
  repoBindings,
  tasks,
  transcriptions,
  type CodingAgentProvider,
  type RepoBinding,
} from '@/database/schema';
import { MemoryInjectorService } from '@/intelligence/context-graph/services/memory-injector.service';
import {
  bindingHintsForTask,
  buildImplementationPrompt,
  normalizeRepoFullName,
  resolveImplementationBaseBranch,
  selectMeetingExcerpts,
  selectRepoBinding,
  type ImplementationTaskSnapshot,
  type PackedMeetingContext,
} from './context-packager';

export interface PackImplementationContextInput {
  organizationId: string;
  userId: string;
  taskId: string;
  repo?: string;
  branch?: string;
  provider?: CodingAgentProvider;
  prUrl?: string | null;
}

export interface PackedImplementationContext {
  task: ImplementationTaskSnapshot;
  repoFullName: string;
  baseBranch: string;
  preferredProvider: CodingAgentProvider | null;
  binding: RepoBinding | null;
  prompt: string;
  meeting: PackedMeetingContext | null;
  mcpUrl: string | null;
}

const MISSING_REPO_MESSAGE =
  'No repository specified. Pass `repo` as owner/name (or a GitHub URL), or create a repo binding for this organization. Collabute will not guess a repository.';

const MISSING_BRANCH_MESSAGE =
  'No base branch specified. Pass `branch`, or create a single repo binding for this repository. Collabute will not guess a branch.';

@Injectable()
export class ContextPackagerService {
  private readonly logger = new Logger(ContextPackagerService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly memoryInjector: MemoryInjectorService,
    private readonly config: ConfigService,
  ) {}

  async pack(input: PackImplementationContextInput): Promise<PackedImplementationContext> {
    const task = await this.loadTask(input.organizationId, input.taskId);
    const requestedRepo = input.repo ? normalizeRepoFullName(input.repo) : null;
    if (input.repo && !requestedRepo) {
      throw new BadRequestException(
        `Invalid repo "${input.repo}". Use owner/name or a github.com URL.`,
      );
    }

    const bindings = await this.drizzle.db
      .select()
      .from(repoBindings)
      .where(eq(repoBindings.organizationId, input.organizationId));

    const binding = requestedRepo ? null : selectRepoBinding(bindings, bindingHintsForTask(task));
    const repoFullName = requestedRepo ?? binding?.repoFullName ?? null;
    if (!repoFullName) {
      throw new BadRequestException(MISSING_REPO_MESSAGE);
    }

    const baseBranch = resolveImplementationBaseBranch({
      requestedBranch: input.branch,
      requestedRepo,
      selectedBinding: binding,
      bindings,
    });
    if (!baseBranch) {
      throw new BadRequestException(MISSING_BRANCH_MESSAGE);
    }
    const meeting = task.meetingId
      ? await this.loadMeetingContext(input.organizationId, task.meetingId, task.title)
      : null;
    const memoryAddendum = await this.loadMemoryAddendum({
      userId: input.userId,
      organizationId: input.organizationId,
      query: task.title,
      meetingId: task.meetingId,
    });
    const mcpUrl = this.resolveMcpUrl();

    return {
      task,
      repoFullName,
      baseBranch,
      preferredProvider: input.provider ?? binding?.preferredProvider ?? null,
      binding,
      meeting,
      mcpUrl,
      prompt: buildImplementationPrompt({
        task,
        repoFullName,
        baseBranch,
        meeting,
        memoryAddendum,
        mcpUrl,
        prUrl: input.prUrl,
      }),
    };
  }

  resolveMcpUrl(): string | null {
    const candidates = [
      this.config.get('MCP_OAUTH_ISSUER'),
      this.config.get('API_URL'),
      this.config.get('APP_URL'),
    ];

    for (const candidate of candidates) {
      if (!candidate?.trim()) continue;
      try {
        return `${new URL(candidate).origin}/api/mcp`;
      } catch {
        continue;
      }
    }

    return null;
  }

  async loadTask(organizationId: string, taskId: string): Promise<ImplementationTaskSnapshot> {
    const [external] = await this.drizzle.db
      .select()
      .from(externalTasks)
      .where(
        and(
          eq(externalTasks.organizationId, organizationId),
          or(
            eq(externalTasks.id, taskId),
            eq(externalTasks.externalId, taskId),
            eq(externalTasks.externalKey, taskId),
          )!,
        ),
      )
      .limit(1);

    if (external) {
      let meetingId: string | null = null;
      if (external.internalTaskId) {
        const [internal] = await this.drizzle.db
          .select({ meetingId: tasks.meetingId })
          .from(tasks)
          .where(eq(tasks.id, external.internalTaskId))
          .limit(1);
        meetingId = internal?.meetingId ?? null;
      }

      return {
        id: external.id,
        title: external.title,
        description: external.description,
        externalKey: external.externalKey,
        externalUrl: external.externalUrl,
        providerType: external.providerType,
        projectId: external.projectId,
        meetingId,
      };
    }

    const [internal] = await this.drizzle.db
      .select({
        id: tasks.id,
        title: tasks.title,
        description: tasks.description,
        meetingId: tasks.meetingId,
      })
      .from(tasks)
      .innerJoin(meetings, eq(tasks.meetingId, meetings.id))
      .where(and(eq(tasks.id, taskId), eq(meetings.organizationId, organizationId)))
      .limit(1);

    if (!internal) {
      throw new NotFoundException(`Task ${taskId} not found`);
    }

    return {
      id: internal.id,
      title: internal.title,
      description: internal.description,
      externalKey: null,
      externalUrl: null,
      providerType: null,
      projectId: null,
      meetingId: internal.meetingId,
    };
  }

  private async loadMeetingContext(
    organizationId: string,
    meetingId: string,
    taskTitle: string,
  ): Promise<PackedMeetingContext | null> {
    try {
      const [meeting] = await this.drizzle.db
        .select({ id: meetings.id, title: meetings.title })
        .from(meetings)
        .where(and(eq(meetings.id, meetingId), eq(meetings.organizationId, organizationId)))
        .limit(1);

      if (!meeting) return null;

      const [transcription] = await this.drizzle.db
        .select({ id: transcriptions.id })
        .from(transcriptions)
        .where(eq(transcriptions.meetingId, meetingId))
        .limit(1);

      const [summary] = transcription
        ? await this.drizzle.db
            .select({ summary: meetingSummaries.summary })
            .from(meetingSummaries)
            .where(eq(meetingSummaries.transcriptionId, transcription.id))
            .limit(1)
        : [undefined];

      const chunks = await this.drizzle.db
        .select({
          text: meetingSearchChunks.text,
          startTime: meetingSearchChunks.startTime,
        })
        .from(meetingSearchChunks)
        .where(
          and(
            eq(meetingSearchChunks.meetingId, meetingId),
            eq(meetingSearchChunks.organizationId, organizationId),
            eq(meetingSearchChunks.source, 'transcript'),
          ),
        )
        .orderBy(asc(meetingSearchChunks.startTime));

      const excerpts = selectMeetingExcerpts(chunks, taskTitle);

      return {
        id: meeting.id,
        title: meeting.title,
        summary: summary?.summary ?? null,
        ...(excerpts.length ? { excerpts } : {}),
      };
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'unknown meeting error';
      this.logger.warn(`Meeting context unavailable for ${meetingId}: ${reason}`);
      return null;
    }
  }

  private async loadMemoryAddendum(input: {
    userId: string;
    organizationId: string;
    query: string;
    meetingId: string | null;
  }): Promise<string | null> {
    try {
      const result = await this.memoryInjector.inject({
        userId: input.userId,
        organizationId: input.organizationId,
        intentType: 'triage',
        query: input.query,
        meetingId: input.meetingId ?? undefined,
      });
      return result.systemPromptAddendum?.trim() || null;
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'unknown memory error';
      this.logger.warn(`Memory bundle unavailable for task "${input.query}": ${reason}`);
      return null;
    }
  }
}
