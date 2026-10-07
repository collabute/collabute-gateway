import type { ImplementationRun, ImplementationRunStatus } from '@/database/schema';
import type { CodingAgentStatus } from './adapters/adapter.types';

export const POLLABLE_RUN_STATUSES: ImplementationRunStatus[] = [
  'queued',
  'running',
  'awaiting_pr',
];

export const PR_MATCH_RUN_STATUSES: ImplementationRunStatus[] = [
  'queued',
  'running',
  'awaiting_pr',
  'pr_ready',
  'in_review',
  'changes_requested',
  'delivered',
];

export const REVIEWABLE_RUN_STATUSES: ImplementationRunStatus[] = [
  'pr_ready',
  'in_review',
  'changes_requested',
];

export interface GithubPullRequestMatch {
  installationId: string;
  repoFullName: string;
  branch: string | null;
  prUrl: string;
}

export interface AppliedImplementationStatus {
  status: ImplementationRunStatus;
  prUrl: string | null;
  branch: string | null;
  error: string | null;
  becamePrReady: boolean;
}

/**
 * How long a run may sit in awaiting_pr after the agent finished before we
 * conclude no PR is coming (the agent made no changes, or PR creation failed).
 */
export const NO_PR_GRACE_MS = 15 * 60 * 1000;

export function resolvePolledStatus(
  run: Pick<ImplementationRun, 'status' | 'prUrl' | 'branch'> & { updatedAt?: Date },
  polled: CodingAgentStatus,
  now: Date = new Date(),
): AppliedImplementationStatus {
  const prUrl = polled.prUrl?.trim() || run.prUrl;
  const branch = polled.branch?.trim() || run.branch;
  const error = polled.error?.trim() || null;

  if (run.status === 'delivered') {
    return {
      status: 'delivered',
      prUrl,
      branch,
      error: null,
      becamePrReady: false,
    };
  }

  if (
    (run.status === 'pr_ready' || run.status === 'in_review') &&
    polled.status !== 'failed' &&
    polled.status !== 'cancelled'
  ) {
    return {
      status: 'in_review',
      prUrl,
      branch,
      error: null,
      becamePrReady: false,
    };
  }

  if (
    run.status === 'changes_requested' &&
    polled.status !== 'failed' &&
    polled.status !== 'cancelled'
  ) {
    return {
      status: 'changes_requested',
      prUrl,
      branch,
      error: null,
      becamePrReady: false,
    };
  }

  if (polled.status === 'failed' || polled.status === 'cancelled') {
    return {
      status: polled.status,
      prUrl,
      branch,
      error,
      becamePrReady: false,
    };
  }

  if (prUrl && polled.status !== 'queued' && polled.status !== 'running') {
    return {
      status: 'in_review',
      prUrl,
      branch,
      error: null,
      becamePrReady: run.status !== 'pr_ready' && run.status !== 'in_review',
    };
  }

  if (
    polled.status === 'awaiting_pr' &&
    run.status === 'awaiting_pr' &&
    run.updatedAt &&
    now.getTime() - run.updatedAt.getTime() >= NO_PR_GRACE_MS
  ) {
    const summary = polled.summary?.trim();
    return {
      status: 'failed',
      prUrl,
      branch,
      error: summary
        ? `The coding agent finished without opening a pull request. It said: ${summary}`
        : 'The coding agent finished without opening a pull request.',
      becamePrReady: false,
    };
  }

  const status: ImplementationRunStatus =
    polled.status === 'queued' || polled.status === 'awaiting_pr' ? polled.status : 'running';

  return {
    status,
    prUrl,
    branch,
    error: null,
    becamePrReady: false,
  };
}

export function applyGithubPrToRun(
  run: Pick<ImplementationRun, 'status' | 'prUrl' | 'branch'>,
  pr: Pick<GithubPullRequestMatch, 'prUrl' | 'branch'>,
): AppliedImplementationStatus {
  const sameKnownPr = Boolean(run.prUrl) && run.prUrl === pr.prUrl;
  const stillInFlight = run.status === 'queued' || run.status === 'running';

  // Follow-up runs copy the existing PR URL. A later synchronize/push must not
  // mark the run in_review while the coding agent is still working.
  if (sameKnownPr && stillInFlight) {
    return {
      status: run.status,
      prUrl: run.prUrl,
      branch: pr.branch ?? run.branch,
      error: null,
      becamePrReady: false,
    };
  }

  return resolvePolledStatus(run, {
    status: 'pr_ready',
    prUrl: pr.prUrl,
    branch: pr.branch ?? undefined,
  });
}

export function parseGithubPullRequestPayload(
  payload: Record<string, unknown>,
): GithubPullRequestMatch | null {
  const action = typeof payload.action === 'string' ? payload.action : '';
  if (
    action !== 'opened' &&
    action !== 'reopened' &&
    action !== 'synchronize' &&
    action !== 'edited' &&
    action !== 'ready_for_review'
  ) {
    return null;
  }

  const installation = asRecord(payload.installation);
  const installationId = asId(installation?.id);
  const pullRequest = asRecord(payload.pull_request);
  const repository = asRecord(payload.repository);
  const head = asRecord(pullRequest?.head);
  const repoFullName =
    asNonEmptyString(asRecord(head?.repo)?.full_name) ??
    asNonEmptyString(repository?.full_name) ??
    asNonEmptyString(asRecord(asRecord(pullRequest?.base)?.repo)?.full_name);
  const prUrl = asNonEmptyString(pullRequest?.html_url);
  const branch = asNonEmptyString(head?.ref);

  if (!installationId || !repoFullName || !prUrl) return null;

  return {
    installationId,
    repoFullName,
    branch,
    prUrl,
  };
}

export function pickMatchingRun(
  runs: ImplementationRun[],
  match: Pick<GithubPullRequestMatch, 'repoFullName' | 'branch' | 'prUrl'>,
): ImplementationRun | undefined {
  const repo = match.repoFullName.toLowerCase();
  const inRepo = runs.filter((run) => run.repoFullName.toLowerCase() === repo);
  if (inRepo.length === 0) return undefined;

  const prUrlMatches = inRepo.filter((run) => run.prUrl === match.prUrl);
  const deliveredPr = prUrlMatches.find((run) => run.status === 'delivered');
  if (deliveredPr) return deliveredPr;
  const activePr = prUrlMatches.find((run) => POLLABLE_RUN_STATUSES.includes(run.status));
  if (activePr) return activePr;
  if (prUrlMatches[0]) return prUrlMatches[0];

  const branch = match.branch?.toLowerCase();
  if (branch) {
    const branchMatches = inRepo.filter((run) => run.branch?.toLowerCase() === branch);
    const activeBranch = branchMatches.find((run) =>
      POLLABLE_RUN_STATUSES.includes(run.status),
    );
    if (activeBranch) return activeBranch;
    return branchMatches[0];
  }

  return undefined;
}

export interface GithubReviewCommentMatch {
  installationId: string;
  repoFullName: string;
  branch: string | null;
  prUrl: string;
  body: string;
  userLogin: string;
  userType: string;
}

export function parseGithubIssueCommentPayload(
  payload: Record<string, unknown>,
): GithubReviewCommentMatch | null {
  const action = typeof payload.action === 'string' ? payload.action : '';
  if (action !== 'created') return null;

  const issue = asRecord(payload.issue);
  const pullRequest = asRecord(issue?.pull_request);
  if (!issue || !pullRequest) return null;

  return parseGithubReviewActor(payload, {
    prUrl:
      asNonEmptyString(pullRequest.html_url) ??
      asNonEmptyString(issue.html_url)?.replace('/issues/', '/pull/') ??
      null,
    branch: null,
    bodySource: asRecord(payload.comment),
  });
}

export function parseGithubPullRequestReviewPayload(
  payload: Record<string, unknown>,
): GithubReviewCommentMatch | null {
  const action = typeof payload.action === 'string' ? payload.action : '';
  if (action !== 'submitted') return null;

  const review = asRecord(payload.review);
  const state = typeof review?.state === 'string' ? review.state.toLowerCase() : '';
  if (state !== 'changes_requested') return null;

  const pullRequest = asRecord(payload.pull_request);
  const head = asRecord(pullRequest?.head);

  return parseGithubReviewActor(payload, {
    prUrl: asNonEmptyString(pullRequest?.html_url),
    branch: asNonEmptyString(head?.ref),
    bodySource: review,
  });
}

export function isGithubWebhookBot(
  user: Pick<GithubReviewCommentMatch, 'userLogin' | 'userType'>,
): boolean {
  return user.userType.toUpperCase() === 'BOT' || user.userLogin.toLowerCase().endsWith('[bot]');
}

export function parseGithubPullRequestNumber(prUrl: string): number | null {
  const match = /github\.com\/[^/]+\/[^/]+\/pull\/(\d+)/i.exec(prUrl);
  if (!match) return null;
  const prNumber = Number(match[1]);
  return Number.isInteger(prNumber) && prNumber > 0 ? prNumber : null;
}

export function truncateImplementationText(value: string, max: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, Math.max(0, max - 1))}…`;
}

export function buildPrReadyComment(prUrl: string, followUp: boolean): string {
  return followUp
    ? `Follow-up implementation is ready on ${prUrl}`
    : `Implementation PR is ready: ${prUrl}`;
}

export function mergeTaskPrMetadata(
  existing: Record<string, unknown> | null | undefined,
  input: { prUrl: string; branch: string | null; runId: string },
): Record<string, unknown> {
  return {
    ...(existing ?? {}),
    prUrl: input.prUrl,
    implementationRunId: input.runId,
    ...(input.branch ? { implementationBranch: input.branch } : {}),
  };
}

function parseGithubReviewActor(
  payload: Record<string, unknown>,
  input: {
    prUrl: string | null;
    branch: string | null;
    bodySource: Record<string, unknown> | null;
  },
): GithubReviewCommentMatch | null {
  const installation = asRecord(payload.installation);
  const repository = asRecord(payload.repository);
  const user = asRecord(input.bodySource?.user);
  const installationId = asId(installation?.id);
  const repoFullName = asNonEmptyString(repository?.full_name);
  const userLogin = asNonEmptyString(user?.login);
  const userType = typeof user?.type === 'string' ? user.type : '';
  const body = typeof input.bodySource?.body === 'string' ? input.bodySource.body : '';

  if (!installationId || !repoFullName || !input.prUrl || !userLogin) return null;

  return {
    installationId,
    repoFullName,
    branch: input.branch,
    prUrl: input.prUrl,
    body,
    userLogin,
    userType,
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function sanitizeImplementationError(message: string): string {
  return message
    .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/clbt_pat_[A-Za-z0-9._-]+/gi, 'clbt_pat_[redacted]')
    .replace(/(?:api[_-]?key|token|secret)\s*[:=]\s*\S+/gi, '[redacted]')
    .slice(0, 500);
}

function asId(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return asNonEmptyString(value);
}
