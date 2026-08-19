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

export function resolvePolledStatus(
  run: Pick<ImplementationRun, 'status' | 'prUrl' | 'branch'>,
  polled: CodingAgentStatus,
): AppliedImplementationStatus {
  const prUrl = polled.prUrl?.trim() || run.prUrl;
  const branch = polled.branch?.trim() || run.branch;
  const error = polled.error?.trim() || null;

  if (run.status === 'pr_ready' && polled.status !== 'failed' && polled.status !== 'cancelled') {
    return {
      status: 'pr_ready',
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
      status: 'pr_ready',
      prUrl,
      branch,
      error: null,
      becamePrReady: run.status !== 'pr_ready',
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
  // mark the run pr_ready while the coding agent is still working.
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

  const active = inRepo.filter((run) => POLLABLE_RUN_STATUSES.includes(run.status));
  const pool = active.length > 0 ? active : inRepo;

  const prUrlMatch = pool.find((run) => run.prUrl && run.prUrl === match.prUrl);
  if (prUrlMatch) return prUrlMatch;

  const branch = match.branch?.toLowerCase();
  if (branch) {
    const branchMatch = pool.find((run) => run.branch?.toLowerCase() === branch);
    if (branchMatch) return branchMatch;
  }

  // One active run on this repo is an identity, not a guess. Multiple active
  // runs must wait for a PR URL or feature-branch match.
  if (active.length === 1) return active[0];
  return undefined;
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
