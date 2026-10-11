import type { ImplementationRun, PullRequestState } from '@/database/schema';
import { parseGithubPullRequestNumber } from './implementation-close-loop';

/**
 * GitHub's view of a run's pull request. Stored next to the run's review
 * status so the meeting trail can show "merged" without changing how runs move
 * through review.
 */
export interface PullRequestSnapshot {
  number: number | null;
  state: PullRequestState;
  mergedAt: Date | null;
  headSha: string | null;
  additions: number | null;
  deletions: number | null;
  changedFiles: number | null;
}

/** Facts GitHub returns for a pull request, from the REST API or a webhook. */
export interface GithubPullRequestFacts {
  number?: number | null;
  state?: string | null;
  merged?: boolean | null;
  mergedAt?: string | null;
  headSha?: string | null;
  additions?: number | null;
  deletions?: number | null;
  changedFiles?: number | null;
}

export interface GithubPullRequestSnapshotEvent {
  installationId: string;
  prUrl: string;
  snapshot: PullRequestSnapshot;
}

/** On-demand checks (opening a meeting) reuse a snapshot this fresh. */
export const PULL_REQUEST_FRESH_MS = 60 * 1000;
/** The background poller re-checks an open pull request this often. */
export const PULL_REQUEST_POLL_INTERVAL_MS = 5 * 60 * 1000;
/** Pull requests older than this are left alone by the poller. */
export const PULL_REQUEST_POLL_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export function resolvePullRequestState(facts: GithubPullRequestFacts): PullRequestState {
  if (facts.merged === true || facts.mergedAt) return 'merged';
  return facts.state === 'closed' ? 'closed' : 'open';
}

export function snapshotFromGithubFacts(
  facts: GithubPullRequestFacts,
  prUrl: string,
): PullRequestSnapshot {
  const state = resolvePullRequestState(facts);
  const mergedAt = facts.mergedAt ? new Date(facts.mergedAt) : null;
  return {
    number: facts.number ?? parseGithubPullRequestNumber(prUrl),
    state,
    mergedAt: mergedAt && !Number.isNaN(mergedAt.getTime()) ? mergedAt : null,
    headSha: facts.headSha ?? null,
    additions: facts.additions ?? null,
    deletions: facts.deletions ?? null,
    changedFiles: facts.changedFiles ?? null,
  };
}

/**
 * Reads any `pull_request` webhook, including `closed`. The review flow's own
 * parser only accepts the actions that mean "a PR is ready to look at".
 */
export function parseGithubPullRequestSnapshotPayload(
  payload: Record<string, unknown>,
): GithubPullRequestSnapshotEvent | null {
  const installationId = asId(asRecord(payload.installation)?.id);
  const pullRequest = asRecord(payload.pull_request);
  const prUrl = asString(pullRequest?.html_url);
  if (!installationId || !pullRequest || !prUrl) return null;

  return {
    installationId,
    prUrl,
    snapshot: snapshotFromGithubFacts(
      {
        number: asNumber(pullRequest.number),
        state: asString(pullRequest.state),
        merged: typeof pullRequest.merged === 'boolean' ? pullRequest.merged : null,
        mergedAt: asString(pullRequest.merged_at),
        headSha: asString(asRecord(pullRequest.head)?.sha),
        additions: asNumber(pullRequest.additions),
        deletions: asNumber(pullRequest.deletions),
        changedFiles: asNumber(pullRequest.changed_files),
      },
      prUrl,
    ),
  };
}

type SnapshotRun = Pick<ImplementationRun, 'prUrl' | 'prState' | 'prCheckedAt'>;

/** A finished pull request (merged or closed) never needs another check. */
export function isPullRequestSettled(run: Pick<ImplementationRun, 'prState'>): boolean {
  return run.prState === 'merged' || run.prState === 'closed';
}

export function needsPullRequestRefresh(
  run: SnapshotRun,
  now: Date,
  maxAgeMs: number,
): boolean {
  if (!run.prUrl || isPullRequestSettled(run)) return false;
  if (!run.prCheckedAt) return true;
  return now.getTime() - run.prCheckedAt.getTime() >= maxAgeMs;
}

/**
 * Column values for a snapshot. Fields GitHub didn't send keep their stored
 * value, so a webhook without diff stats doesn't erase them.
 */
export function snapshotToRunColumns(snapshot: PullRequestSnapshot, checkedAt: Date) {
  return {
    prState: snapshot.state,
    prMergedAt: snapshot.mergedAt,
    prCheckedAt: checkedAt,
    ...(snapshot.number !== null ? { prNumber: snapshot.number } : {}),
    ...(snapshot.headSha !== null ? { prHeadSha: snapshot.headSha } : {}),
    ...(snapshot.additions !== null ? { prAdditions: snapshot.additions } : {}),
    ...(snapshot.deletions !== null ? { prDeletions: snapshot.deletions } : {}),
    ...(snapshot.changedFiles !== null ? { prChangedFiles: snapshot.changedFiles } : {}),
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function asId(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return asString(value);
}
