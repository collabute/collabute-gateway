import type { ImplementationRun } from '@/database/schema';
import {
  applyGithubPrToRun,
  buildPrReadyComment,
  isGithubWebhookBot,
  mergeTaskPrMetadata,
  parseGithubIssueCommentPayload,
  parseGithubPullRequestNumber,
  parseGithubPullRequestPayload,
  parseGithubPullRequestReviewPayload,
  pickMatchingRun,
  resolvePolledStatus,
  sanitizeImplementationError,
  truncateImplementationText,
} from './implementation-close-loop';

function run(overrides: Partial<ImplementationRun>): ImplementationRun {
  return {
    id: 'run_1',
    organizationId: 'org_1',
    taskId: 'task_1',
    proposalId: 'prop_1',
    provider: 'cursor',
    externalRunId: 'ext_1',
    agentUrl: null,
    repoFullName: 'acme/web',
    promptSnapshot: 'Implement it',
    status: 'running',
    branch: 'main',
    prUrl: null,
    prNumber: null,
    prState: null,
    prMergedAt: null,
    prHeadSha: null,
    prAdditions: null,
    prDeletions: null,
    prChangedFiles: null,
    prCheckedAt: null,
    error: null,
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
    ...overrides,
  };
}

describe('implementation close-loop helpers', () => {
  it('promotes to in_review once a PR URL appears', () => {
    const applied = resolvePolledStatus(run({ status: 'running' }), {
      status: 'awaiting_pr',
      prUrl: 'https://github.com/acme/web/pull/4',
      branch: 'cursor/logout',
    });

    expect(applied).toEqual({
      status: 'in_review',
      prUrl: 'https://github.com/acme/web/pull/4',
      branch: 'cursor/logout',
      error: null,
      becamePrReady: true,
    });
  });

  it('fails a run whose agent finished without a PR after the grace period', () => {
    const finishedAt = new Date('2026-10-07T10:00:00.000Z');
    const stuck = run({ status: 'awaiting_pr', branch: null, updatedAt: finishedAt });
    const polled = { status: 'awaiting_pr' as const, summary: 'No changes were needed.' };

    expect(
      resolvePolledStatus(stuck, polled, new Date('2026-10-07T10:05:00.000Z')).status,
    ).toBe('awaiting_pr');
    expect(resolvePolledStatus(stuck, polled, new Date('2026-10-07T10:16:00.000Z'))).toEqual({
      status: 'failed',
      prUrl: null,
      branch: null,
      error:
        'The coding agent finished without opening a pull request. It said: No changes were needed.',
      becamePrReady: false,
    });
  });

  it('keeps a discovered PR URL without promoting while the agent is still running', () => {
    const applied = resolvePolledStatus(run({ status: 'running' }), {
      status: 'running',
      prUrl: 'https://github.com/acme/web/pull/4',
      branch: 'cursor/logout',
    });

    expect(applied).toEqual({
      status: 'running',
      prUrl: 'https://github.com/acme/web/pull/4',
      branch: 'cursor/logout',
      error: null,
      becamePrReady: false,
    });
  });

  it('does not re-notify when the run is already pr_ready or in_review', () => {
    const alreadyReady = resolvePolledStatus(
      run({
        status: 'pr_ready',
        prUrl: 'https://github.com/acme/web/pull/4',
        branch: 'cursor/logout',
      }),
      { status: 'running', prUrl: 'https://github.com/acme/web/pull/4' },
    );

    expect(alreadyReady.status).toBe('in_review');
    expect(alreadyReady.becamePrReady).toBe(false);

    const alreadyInReview = resolvePolledStatus(
      run({
        status: 'in_review',
        prUrl: 'https://github.com/acme/web/pull/4',
        branch: 'cursor/logout',
      }),
      { status: 'awaiting_pr', prUrl: 'https://github.com/acme/web/pull/4' },
    );
    expect(alreadyInReview.status).toBe('in_review');
    expect(alreadyInReview.becamePrReady).toBe(false);
  });

  it('keeps changes_requested unless the vendor reports failed or cancelled', () => {
    const applied = resolvePolledStatus(
      run({
        status: 'changes_requested',
        prUrl: 'https://github.com/acme/web/pull/4',
      }),
      { status: 'pr_ready', prUrl: 'https://github.com/acme/web/pull/4' },
    );
    expect(applied.status).toBe('changes_requested');
    expect(applied.becamePrReady).toBe(false);
  });

  it('never reopens a delivered run', () => {
    const applied = resolvePolledStatus(
      run({
        status: 'delivered',
        prUrl: 'https://github.com/acme/web/pull/4',
      }),
      { status: 'pr_ready', prUrl: 'https://github.com/acme/web/pull/4' },
    );
    expect(applied.status).toBe('delivered');
    expect(applied.becamePrReady).toBe(false);
  });

  it('keeps failed and cancelled adapter statuses', () => {
    expect(resolvePolledStatus(run({ status: 'running' }), { status: 'failed', error: 'boom' })).toEqual(
      {
        status: 'failed',
        prUrl: null,
        branch: 'main',
        error: 'boom',
        becamePrReady: false,
      },
    );
  });

  it('parses GitHub pull_request opened payloads', () => {
    expect(
      parseGithubPullRequestPayload({
        action: 'opened',
        installation: { id: 99 },
        repository: { full_name: 'acme/web' },
        pull_request: {
          html_url: 'https://github.com/acme/web/pull/4',
          head: { ref: 'cursor/logout' },
        },
      }),
    ).toEqual({
      installationId: '99',
      repoFullName: 'acme/web',
      branch: 'cursor/logout',
      prUrl: 'https://github.com/acme/web/pull/4',
    });
  });

  it('ignores pull_request actions that are not open/update', () => {
    expect(
      parseGithubPullRequestPayload({
        action: 'closed',
        installation: { id: 99 },
        repository: { full_name: 'acme/web' },
        pull_request: { html_url: 'https://github.com/acme/web/pull/4' },
      }),
    ).toBeNull();
  });

  it('matches a run only by exact PR URL or branch', () => {
    const branchHit = run({ id: 'by_branch', branch: 'cursor/logout', status: 'awaiting_pr' });
    const other = run({ id: 'other', repoFullName: 'acme/other', status: 'running' });
    expect(
      pickMatchingRun([other, branchHit], {
        repoFullName: 'acme/web',
        branch: 'cursor/logout',
        prUrl: 'https://github.com/acme/web/pull/4',
      })?.id,
    ).toBe('by_branch');

    expect(
      pickMatchingRun([run({ id: 'active', branch: null, status: 'running' })], {
        repoFullName: 'acme/web',
        branch: 'cursor/new',
        prUrl: 'https://github.com/acme/web/pull/9',
      })?.id,
    ).toBeUndefined();

    expect(
      pickMatchingRun(
        [
          run({ id: 'one', branch: null, status: 'running' }),
          run({ id: 'two', branch: null, status: 'running', taskId: 'task_2' }),
        ],
        {
          repoFullName: 'acme/web',
          branch: 'cursor/new',
          prUrl: 'https://github.com/acme/web/pull/9',
        },
      ),
    ).toBeUndefined();

    expect(
      pickMatchingRun(
        [
          run({
            id: 'old_ready',
            status: 'pr_ready',
            prUrl: 'https://github.com/acme/web/pull/4',
            branch: 'cursor/logout',
          }),
          run({
            id: 'follow_up',
            status: 'running',
            branch: 'cursor/logout',
            prUrl: 'https://github.com/acme/web/pull/4',
          }),
        ],
        {
          repoFullName: 'acme/web',
          branch: 'cursor/logout',
          prUrl: 'https://github.com/acme/web/pull/4',
        },
      )?.id,
    ).toBe('follow_up');

    expect(
      pickMatchingRun(
        [
          run({
            id: 'delivered',
            status: 'delivered',
            prUrl: 'https://github.com/acme/web/pull/4',
          }),
          run({
            id: 'active',
            status: 'running',
            prUrl: 'https://github.com/acme/web/pull/4',
          }),
        ],
        {
          repoFullName: 'acme/web',
          branch: 'cursor/logout',
          prUrl: 'https://github.com/acme/web/pull/4',
        },
      )?.id,
    ).toBe('delivered');
  });

  it('applies a GitHub PR onto a running run', () => {
    const applied = applyGithubPrToRun(run({ status: 'running', prUrl: null }), {
      prUrl: 'https://github.com/acme/web/pull/4',
      branch: 'cursor/logout',
    });
    expect(applied.status).toBe('in_review');
    expect(applied.becamePrReady).toBe(true);
  });

  it('does not promote a follow-up run when the known PR is pushed again', () => {
    const applied = applyGithubPrToRun(
      run({
        status: 'running',
        prUrl: 'https://github.com/acme/web/pull/4',
        branch: 'cursor/logout',
      }),
      {
        prUrl: 'https://github.com/acme/web/pull/4',
        branch: 'cursor/logout',
      },
    );
    expect(applied.status).toBe('running');
    expect(applied.becamePrReady).toBe(false);
  });

  it('builds Linear/Jira comment text', () => {
    expect(buildPrReadyComment('https://github.com/acme/web/pull/4', false)).toContain(
      'https://github.com/acme/web/pull/4',
    );
    expect(buildPrReadyComment('https://github.com/acme/web/pull/4', true)).toContain('Follow-up');
  });

  it('merges the PR URL onto existing task provider metadata', () => {
    expect(
      mergeTaskPrMetadata(
        { stateId: 'state_1', stateName: 'In Progress' },
        {
          prUrl: 'https://github.com/acme/web/pull/4',
          branch: 'cursor/logout',
          runId: 'run_1',
        },
      ),
    ).toEqual({
      stateId: 'state_1',
      stateName: 'In Progress',
      prUrl: 'https://github.com/acme/web/pull/4',
      implementationRunId: 'run_1',
      implementationBranch: 'cursor/logout',
    });
  });

  it('parses a pull-request issue_comment and skips bots', () => {
    expect(
      parseGithubIssueCommentPayload({
        action: 'created',
        installation: { id: 99 },
        repository: { full_name: 'acme/web' },
        issue: {
          html_url: 'https://github.com/acme/web/issues/4',
          pull_request: { html_url: 'https://github.com/acme/web/pull/4' },
        },
        comment: {
          body: 'Please add a test',
          user: { login: 'ada', type: 'User' },
        },
      }),
    ).toEqual({
      installationId: '99',
      repoFullName: 'acme/web',
      branch: null,
      prUrl: 'https://github.com/acme/web/pull/4',
      body: 'Please add a test',
      userLogin: 'ada',
      userType: 'User',
    });

    expect(
      parseGithubIssueCommentPayload({
        action: 'edited',
        installation: { id: 99 },
        repository: { full_name: 'acme/web' },
        issue: { pull_request: { html_url: 'https://github.com/acme/web/pull/4' } },
        comment: { body: 'edited', user: { login: 'ada', type: 'User' } },
      }),
    ).toBeNull();

    expect(
      isGithubWebhookBot({ userLogin: 'cursor[bot]', userType: 'Bot' }),
    ).toBe(true);
    expect(isGithubWebhookBot({ userLogin: 'ada', userType: 'User' })).toBe(false);
  });

  it('parses pull_request_review submitted with changes_requested', () => {
    expect(
      parseGithubPullRequestReviewPayload({
        action: 'submitted',
        installation: { id: 99 },
        repository: { full_name: 'acme/web' },
        pull_request: {
          html_url: 'https://github.com/acme/web/pull/4',
          head: { ref: 'cursor/logout' },
        },
        review: {
          state: 'changes_requested',
          body: 'Needs a test',
          user: { login: 'ada', type: 'User' },
        },
      }),
    ).toEqual({
      installationId: '99',
      repoFullName: 'acme/web',
      branch: 'cursor/logout',
      prUrl: 'https://github.com/acme/web/pull/4',
      body: 'Needs a test',
      userLogin: 'ada',
      userType: 'User',
    });

    expect(
      parseGithubPullRequestReviewPayload({
        action: 'submitted',
        installation: { id: 99 },
        repository: { full_name: 'acme/web' },
        pull_request: { html_url: 'https://github.com/acme/web/pull/4' },
        review: { state: 'approved', body: 'lgtm', user: { login: 'ada', type: 'User' } },
      }),
    ).toBeNull();
  });

  it('parses a GitHub PR number and truncates review text', () => {
    expect(parseGithubPullRequestNumber('https://github.com/acme/web/pull/4')).toBe(4);
    expect(parseGithubPullRequestNumber('https://github.com/acme/web')).toBeNull();
    expect(truncateImplementationText('  short  ', 8)).toBe('short');
    expect(truncateImplementationText('hello world', 8)).toBe('hello w…');
  });

  it('redacts bearer and Collabute MCP tokens from launch errors', () => {
    expect(
      sanitizeImplementationError('Authorization: Bearer clbt_pat_abc.secret failed'),
    ).toBe('Authorization: Bearer [redacted] failed');
    expect(sanitizeImplementationError('token leaked clbt_pat_abc.def-ghi')).toBe(
      'token leaked clbt_pat_[redacted]',
    );
  });
});
