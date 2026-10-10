import { forwardRef, Inject, Injectable, Logger } from '@nestjs/common';
import { and, asc, eq, gt, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import { githubInstallations, implementationRuns, type ImplementationRun } from '@/database/schema';
import { GithubAppService } from '@/integrations/github/github-app.service';
import { parseGithubPullRequestNumber } from './implementation-close-loop';
import {
  needsPullRequestRefresh,
  parseGithubPullRequestSnapshotPayload,
  PULL_REQUEST_POLL_INTERVAL_MS,
  PULL_REQUEST_POLL_MAX_AGE_MS,
  snapshotFromGithubFacts,
  snapshotToRunColumns,
  type PullRequestSnapshot,
} from './pull-request-snapshot';

/** Upper bound on GitHub calls per poller pass. */
const POLL_BATCH_SIZE = 25;

/**
 * Keeps each run's pull request snapshot (state, merge time, diff stats) in
 * step with GitHub, three ways: webhooks as they arrive, a background poll for
 * open pull requests, and an on-demand check when someone opens a meeting.
 *
 * It only writes the pr_* columns. The review flow (status) is owned by
 * ImplementationStatusService and ImplementationReviewService.
 */
@Injectable()
export class PullRequestTrackerService {
  private readonly logger = new Logger(PullRequestTrackerService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    @Inject(forwardRef(() => GithubAppService))
    private readonly githubApp: GithubAppService,
  ) {}

  /** Any `pull_request` webhook, including `closed`. */
  async recordWebhook(payload: Record<string, unknown>): Promise<void> {
    const event = parseGithubPullRequestSnapshotPayload(payload);
    if (!event) return;

    const [installation] = await this.drizzle.db
      .select({ organizationId: githubInstallations.organizationId })
      .from(githubInstallations)
      .where(eq(githubInstallations.installationId, event.installationId))
      .limit(1);
    if (!installation) return;

    await this.saveSnapshot(installation.organizationId, event.prUrl, event.snapshot);
  }

  /** Background pass: re-check open pull requests that haven't been checked lately. */
  async refreshStale(now: Date = new Date()): Promise<{ checked: number; settled: number }> {
    const runs = await this.drizzle.db
      .select()
      .from(implementationRuns)
      .where(
        and(
          isNotNull(implementationRuns.prUrl),
          or(isNull(implementationRuns.prState), eq(implementationRuns.prState, 'open')),
          or(
            isNull(implementationRuns.prCheckedAt),
            lt(
              implementationRuns.prCheckedAt,
              new Date(now.getTime() - PULL_REQUEST_POLL_INTERVAL_MS),
            ),
          ),
          gt(implementationRuns.createdAt, new Date(now.getTime() - PULL_REQUEST_POLL_MAX_AGE_MS)),
        ),
      )
      .orderBy(sql`${implementationRuns.prCheckedAt} asc nulls first`, asc(implementationRuns.id))
      .limit(POLL_BATCH_SIZE);

    const snapshots = await this.refreshPullRequests(uniqueByPrUrl(runs), now);
    const settled = [...snapshots.values()].filter((snapshot) => snapshot.state !== 'open');
    return { checked: snapshots.size, settled: settled.length };
  }

  /**
   * On-demand check for the given runs: refreshes any open pull request whose
   * snapshot is older than `maxAgeMs`, and returns the runs with fresh values.
   * GitHub failures leave the stored snapshot in place.
   */
  async refreshRuns(
    runs: ImplementationRun[],
    maxAgeMs: number,
    now: Date = new Date(),
  ): Promise<ImplementationRun[]> {
    const stale = uniqueByPrUrl(runs.filter((run) => needsPullRequestRefresh(run, now, maxAgeMs)));
    if (stale.length === 0) return runs;

    const snapshots = await this.refreshPullRequests(stale, now);
    return runs.map((run) => {
      const snapshot = run.prUrl ? snapshots.get(run.prUrl) : undefined;
      return snapshot ? { ...run, ...snapshotToRunColumns(snapshot, now) } : run;
    });
  }

  private async refreshPullRequests(
    runs: ImplementationRun[],
    now: Date,
  ): Promise<Map<string, PullRequestSnapshot>> {
    const results = await Promise.allSettled(
      runs.map(async (run) => {
        const snapshot = await this.fetchSnapshot(run);
        if (!snapshot || !run.prUrl) return null;
        await this.saveSnapshot(run.organizationId, run.prUrl, snapshot, now);
        return [run.prUrl, snapshot] as const;
      }),
    );

    const snapshots = new Map<string, PullRequestSnapshot>();
    results.forEach((result, index) => {
      if (result.status === 'fulfilled') {
        if (result.value) snapshots.set(result.value[0], result.value[1]);
        return;
      }
      const message = result.reason instanceof Error ? result.reason.message : 'check failed';
      this.logger.warn(`Could not check pull request for run ${runs[index].id}: ${message}`);
    });
    return snapshots;
  }

  private async fetchSnapshot(run: ImplementationRun): Promise<PullRequestSnapshot | null> {
    if (!run.prUrl) return null;
    const prNumber = run.prNumber ?? parseGithubPullRequestNumber(run.prUrl);
    if (!prNumber) return null;

    const pull = await this.githubApp.getPullRequest(
      run.organizationId,
      run.repoFullName,
      prNumber,
    );
    return snapshotFromGithubFacts(pull, run.prUrl);
  }

  /**
   * Writes the snapshot onto every run that shares the pull request (follow-up
   * runs reuse the original PR). updated_at is left alone on purpose: the
   * review flow uses it for its own timing and matching.
   */
  private async saveSnapshot(
    organizationId: string,
    prUrl: string,
    snapshot: PullRequestSnapshot,
    checkedAt: Date = new Date(),
  ): Promise<void> {
    await this.drizzle.db
      .update(implementationRuns)
      .set({
        ...snapshotToRunColumns(snapshot, checkedAt),
        updatedAt: sql`${implementationRuns.updatedAt}`,
      })
      .where(
        and(
          eq(implementationRuns.organizationId, organizationId),
          eq(implementationRuns.prUrl, prUrl),
        ),
      );
  }
}

function uniqueByPrUrl(runs: ImplementationRun[]): ImplementationRun[] {
  const seen = new Set<string>();
  return runs.filter((run) => {
    if (!run.prUrl || seen.has(run.prUrl)) return false;
    seen.add(run.prUrl);
    return true;
  });
}

