import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
  forwardRef,
} from '@nestjs/common';
import { and, desc, eq, sql } from 'drizzle-orm';
import { AgentProposalsService } from '@/agent/agent-proposals/agent-proposals.service';
import { DrizzleService } from '@/database/drizzle.service';
import { isUniqueViolation } from '@/database/pg-error.util';
import {
  AGENT_WRITE_PROPOSAL_ACTION,
  agentWriteProposals,
  githubInstallations,
  implementationRuns,
  type ImplementationRun,
} from '@/database/schema';
import { GithubAppService } from '@/integrations/github/github-app.service';
import { ContextPackagerService } from './context-packager.service';
import {
  isGithubWebhookBot,
  parseGithubIssueCommentPayload,
  parseGithubPullRequestNumber,
  parseGithubPullRequestReviewPayload,
  POLLABLE_RUN_STATUSES,
  REVIEWABLE_RUN_STATUSES,
  truncateImplementationText,
  type GithubReviewCommentMatch,
} from './implementation-close-loop';
import {
  IMPLEMENTATION_TRACKER_STATUS,
  ImplementationTrackerService,
} from './implementation-tracker.service';
import { ImplementationService, toImplementationRunDto } from './implementation.service';
import type {
  ImplementationProposalDto,
  ImplementationReviewActionDto,
  ImplementationReviewCheckDto,
  ImplementationReviewDto,
  LaunchImplementationPayload,
} from './implementation.types';

const REVIEW_SUMMARY_MAX = 2000;
const REVIEW_COMMENT_MAX = 1500;

@Injectable()
export class ImplementationReviewService {
  private readonly logger = new Logger(ImplementationReviewService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly implementations: ImplementationService,
    private readonly proposals: AgentProposalsService,
    private readonly packager: ContextPackagerService,
    @Inject(forwardRef(() => GithubAppService))
    private readonly githubApp: GithubAppService,
    private readonly tracker: ImplementationTrackerService,
  ) {}

  async getReview(organizationId: string, runId: string): Promise<ImplementationReviewDto> {
    const run = await this.implementations.requireRun(organizationId, runId);
    const emptyGithub = {
      available: false,
      unavailableReason: 'GitHub review data is unavailable.',
      title: null,
      summary: null,
      filesChanged: null,
      additions: null,
      deletions: null,
      ci: [] as ImplementationReviewCheckDto[],
    };

    const base = {
      runId: run.id,
      status: run.status,
      prUrl: run.prUrl,
      agentUrl: run.agentUrl,
      repoFullName: run.repoFullName,
      branch: run.branch,
    };

    const prNumber = run.prUrl ? parseGithubPullRequestNumber(run.prUrl) : null;
    if (!prNumber) {
      return { ...base, ...emptyGithub };
    }

    try {
      const pull = await this.githubApp.getPullRequest(
        organizationId,
        run.repoFullName,
        prNumber,
      );
      const summary = pull.body ? truncateImplementationText(pull.body, REVIEW_SUMMARY_MAX) : null;
      if (!pull.headSha) {
        return {
          ...base,
          available: false,
          unavailableReason: 'GitHub CI status is unavailable.',
          title: pull.title,
          summary,
          filesChanged: pull.changedFiles,
          additions: pull.additions,
          deletions: pull.deletions,
          ci: [],
        };
      }

      let ci: ImplementationReviewCheckDto[];
      try {
        ci = await this.githubApp.listCheckRuns(
          organizationId,
          run.repoFullName,
          pull.headSha,
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : 'check-runs failed';
        this.logger.warn(`Could not list check runs for ${run.id}: ${message}`);
        return {
          ...base,
          available: false,
          unavailableReason: 'GitHub CI status is unavailable.',
          title: pull.title,
          summary,
          filesChanged: pull.changedFiles,
          additions: pull.additions,
          deletions: pull.deletions,
          ci: [],
        };
      }

      return {
        ...base,
        available: true,
        unavailableReason: null,
        title: pull.title,
        summary,
        filesChanged: pull.changedFiles,
        additions: pull.additions,
        deletions: pull.deletions,
        ci,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'pull request failed';
      this.logger.warn(`Could not load GitHub review for ${run.id}: ${message}`);
      return { ...base, ...emptyGithub };
    }
  }

  async submitReview(input: {
    organizationId: string;
    userId: string;
    runId: string;
    action: 'accept' | 'request_changes';
    note?: string;
  }): Promise<ImplementationReviewActionDto> {
    const run = await this.implementations.requireRun(input.organizationId, input.runId);
    if (!REVIEWABLE_RUN_STATUSES.includes(run.status)) {
      throw new BadRequestException(
        `Cannot review a ${run.status} implementation run`,
      );
    }

    return input.action === 'accept'
      ? this.accept(run, input.userId)
      : this.requestChanges(run, input.userId, input.note);
  }

  async handleGithubIssueComment(payload: Record<string, unknown>): Promise<void> {
    const parsed = parseGithubIssueCommentPayload(payload);
    if (!parsed || isGithubWebhookBot(parsed)) return;
    await this.applyGithubReviewFeedback(parsed);
  }

  async handleGithubPullRequestReview(payload: Record<string, unknown>): Promise<void> {
    const parsed = parseGithubPullRequestReviewPayload(payload);
    if (!parsed || isGithubWebhookBot(parsed)) return;
    await this.applyGithubReviewFeedback(parsed);
  }

  private async accept(
    run: ImplementationRun,
    userId: string,
  ): Promise<ImplementationReviewActionDto> {
    const review = await this.getReview(run.organizationId, run.id);
    if (!review.available) {
      throw new ServiceUnavailableException(review.unavailableReason);
    }

    const updated = await this.setStatus(run, 'delivered');
    await this.rejectPendingFollowUps(updated, userId);
    const prUrl = updated.prUrl ?? run.prUrl;
    await this.tracker.notifyTracker(updated, {
      comment: prUrl ? `Implementation accepted: ${prUrl}` : 'Implementation accepted',
      status: IMPLEMENTATION_TRACKER_STATUS.done,
    });
    return { run: toImplementationRunDto(updated), proposal: null };
  }

  private async requestChanges(
    run: ImplementationRun,
    userId: string,
    note?: string,
  ): Promise<ImplementationReviewActionDto> {
    const updated = await this.setStatus(run, 'changes_requested');
    const prUrl = updated.prUrl ?? run.prUrl;
    const trimmedNote = note?.trim();
    await this.tracker.notifyTracker(updated, {
      comment: trimmedNote
        ? `Changes requested on implementation: ${trimmedNote}`
        : prUrl
          ? `Changes requested on ${prUrl}`
          : 'Changes requested on this implementation',
    });

    const proposal = await this.ensureFollowUpProposal({
      run: updated,
      userId,
      promptNote: trimmedNote || (prUrl ? `Address review comments on ${prUrl}` : 'Address review comments'),
      pack: true,
      // The user just wrote this note; don't hand back an older pending
      // proposal that doesn't include it.
      replacePending: true,
    });

    return { run: toImplementationRunDto(updated), proposal };
  }

  private async applyGithubReviewFeedback(match: GithubReviewCommentMatch): Promise<void> {
    const [installation] = await this.drizzle.db
      .select({ organizationId: githubInstallations.organizationId })
      .from(githubInstallations)
      .where(eq(githubInstallations.installationId, match.installationId))
      .limit(1);
    if (!installation) return;

    const candidates = await this.drizzle.db
      .select()
      .from(implementationRuns)
      .where(eq(implementationRuns.organizationId, installation.organizationId))
      .orderBy(desc(implementationRuns.updatedAt));

    let matchingRuns = candidates.filter(
      (run) =>
        run.repoFullName.toLowerCase() === match.repoFullName.toLowerCase() &&
        run.prUrl === match.prUrl,
    );
    if (matchingRuns.length === 0 && !match.branch) {
      const prNumber = parseGithubPullRequestNumber(match.prUrl);
      if (prNumber) {
        try {
          const pull = await this.githubApp.getPullRequest(
            installation.organizationId,
            match.repoFullName,
            prNumber,
          );
          if (pull.headBranch) {
            matchingRuns = candidates.filter(
              (run) =>
                run.repoFullName.toLowerCase() === match.repoFullName.toLowerCase() &&
                run.branch?.toLowerCase() === pull.headBranch?.toLowerCase() &&
                POLLABLE_RUN_STATUSES.includes(run.status),
            );
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : 'pull request failed';
          this.logger.warn(`Could not resolve review comment PR branch: ${message}`);
        }
      }
    }
    if (matchingRuns.some((run) => run.status === 'delivered')) return;

    const run =
      matchingRuns.find((candidate) => POLLABLE_RUN_STATUSES.includes(candidate.status)) ??
      matchingRuns.find((candidate) => REVIEWABLE_RUN_STATUSES.includes(candidate.status));
    if (!run) return;

    const updated = REVIEWABLE_RUN_STATUSES.includes(run.status)
      ? await this.setStatus(run, 'changes_requested')
      : run;

    const [proposal] = await this.drizzle.db
      .select({ userId: agentWriteProposals.userId })
      .from(agentWriteProposals)
      .where(eq(agentWriteProposals.id, updated.proposalId))
      .limit(1);
    if (!proposal?.userId) return;

    const commentBody = truncateImplementationText(match.body, REVIEW_COMMENT_MAX);
    const promptNote = [
      `Address review comments on ${match.prUrl}`,
      commentBody ? `\nGitHub comment from @${match.userLogin}:\n${commentBody}` : '',
    ]
      .join('')
      .trim();

    await this.ensureFollowUpProposal({
      run: updated,
      userId: proposal.userId,
      promptNote,
      pack: false,
    });
  }

  private async ensureFollowUpProposal(input: {
    run: ImplementationRun;
    userId: string;
    promptNote: string;
    pack: boolean;
    replacePending?: boolean;
  }): Promise<ImplementationProposalDto | null> {
    if (input.replacePending) {
      await this.implementations.supersedePendingProposals(
        input.run.organizationId,
        input.run.taskId,
        input.userId,
      );
    }
    const existing = await this.implementations.findPendingProposal(
      input.run.organizationId,
      input.run.taskId,
    );
    if (existing) return existing;

    const prUrl = input.run.prUrl;
    let prompt = input.promptNote;
    if (input.pack) {
      try {
        const packed = await this.packager.pack({
          organizationId: input.run.organizationId,
          userId: input.userId,
          taskId: input.run.taskId,
          repo: input.run.repoFullName,
          branch: input.run.branch ?? undefined,
          provider: input.run.provider,
          prUrl,
        });
        prompt = `${packed.prompt}\n\n## Review feedback\n${input.promptNote}`;
      } catch (error) {
        const message = error instanceof Error ? error.message : 'pack failed';
        this.logger.warn(`Could not pack review follow-up for ${input.run.id}: ${message}`);
      }
    }

    const payload: LaunchImplementationPayload = {
      taskId: input.run.taskId,
      provider: input.run.provider,
      repoFullName: input.run.repoFullName,
      baseBranch: input.run.branch?.trim() || 'HEAD',
      prompt,
      prUrl,
      followUp: true,
      sessionAgentId: input.run.externalRunId,
      agentUrl: input.run.agentUrl,
    };

    let created: Awaited<ReturnType<AgentProposalsService['create']>>;
    try {
      created = await this.proposals.create({
        organizationId: input.run.organizationId,
        userId: input.userId,
        provider: 'coding_agent',
        actionType: AGENT_WRITE_PROPOSAL_ACTION.LAUNCH_IMPLEMENTATION,
        payload: { ...payload },
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      return this.implementations.findPendingProposal(
        input.run.organizationId,
        input.run.taskId,
      );
    }
    if (!created) return null;

    const current = await this.implementations.requireRun(
      input.run.organizationId,
      input.run.id,
    );
    if (current.status === 'delivered') {
      await this.drizzle.db
        .update(agentWriteProposals)
        .set({
          status: 'rejected',
          reason: 'Implementation accepted',
          rejectedAt: new Date(),
        })
        .where(
          and(
            eq(agentWriteProposals.id, created.id),
            eq(agentWriteProposals.status, 'pending'),
          ),
        );
      return null;
    }

    return {
      proposalId: created.id,
      status: created.status,
      autoApproved: false,
      actionType: AGENT_WRITE_PROPOSAL_ACTION.LAUNCH_IMPLEMENTATION,
      provider: input.run.provider,
      repoFullName: input.run.repoFullName,
      branch: payload.baseBranch,
      taskId: input.run.taskId,
    };
  }

  private async setStatus(
    run: ImplementationRun,
    status: 'changes_requested' | 'delivered',
  ): Promise<ImplementationRun> {
    const [updated] = await this.drizzle.db
      .update(implementationRuns)
      .set({ status, error: null })
      .where(and(eq(implementationRuns.id, run.id), eq(implementationRuns.status, run.status)))
      .returning();

    if (!updated) {
      throw new ConflictException('Implementation review changed before this decision completed');
    }

    return updated;
  }

  private async rejectPendingFollowUps(
    run: ImplementationRun,
    userId: string,
  ): Promise<void> {
    await this.drizzle.db
      .update(agentWriteProposals)
      .set({
        status: 'rejected',
        reason: 'Implementation accepted',
        rejectedBy: userId,
        rejectedAt: new Date(),
      })
      .where(
        and(
          eq(agentWriteProposals.organizationId, run.organizationId),
          eq(agentWriteProposals.status, 'pending'),
          eq(agentWriteProposals.provider, 'coding_agent'),
          eq(
            agentWriteProposals.actionType,
            AGENT_WRITE_PROPOSAL_ACTION.LAUNCH_IMPLEMENTATION,
          ),
          sql`${agentWriteProposals.payload}->>'taskId' = ${run.taskId}`,
        ),
      );
  }
}
