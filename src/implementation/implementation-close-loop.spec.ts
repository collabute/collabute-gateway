import type { ImplementationRun } from '@/database/schema';
import {
  applyGithubPrToRun,
  buildPrReadyComment,
  mergeTaskPrMetadata,
  parseGithubPullRequestPayload,
  pickMatchingRun,
  resolvePolledStatus,
  sanitizeImplementationError,
} from './implementation-close-loop';

function run(overrides: Partial<ImplementationRun>): ImplementationRun {
  return {
    id: 'run_1',
    organizationId: 'org_1',
    taskId: 'task_1',
    proposalId: 'prop_1',
    provider: 'cursor',
    externalRunId: 'ext_1',
    repoFullName: 'acme/web',
    promptSnapshot: 'Implement it',
    status: 'running',
    branch: 'main',
    prUrl: null,
    error: null,
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
    ...overrides,
  };
}

describe('implementation close-loop helpers', () => {
  it('promotes to pr_ready once a PR URL appears', () => {
    const applied = resolvePolledStatus(run({ status: 'running' }), {
      status: 'awaiting_pr',
      prUrl: 'https://github.com/acme/web/pull/4',
      branch: 'cursor/logout',
    });

    expect(applied).toEqual({
      status: 'pr_ready',
      prUrl: 'https://github.com/acme/web/pull/4',
      branch: 'cursor/logout',
      error: null,
      becamePrReady: true,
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

  it('does not re-notify when the run is already pr_ready', () => {
    const applied = resolvePolledStatus(
      run({
        status: 'pr_ready',
        prUrl: 'https://github.com/acme/web/pull/4',
        branch: 'cursor/logout',
      }),
      { status: 'running', prUrl: 'https://github.com/acme/web/pull/4' },
    );

    expect(applied.status).toBe('pr_ready');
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

  it('matches a run by repo and branch, then by active repo', () => {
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
    ).toBe('active');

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
          run({ id: 'follow_up', status: 'running', branch: 'cursor/logout', prUrl: null }),
        ],
        {
          repoFullName: 'acme/web',
          branch: 'cursor/logout',
          prUrl: 'https://github.com/acme/web/pull/4',
        },
      )?.id,
    ).toBe('follow_up');
  });

  it('applies a GitHub PR onto a running run', () => {
    const applied = applyGithubPrToRun(run({ status: 'running', prUrl: null }), {
      prUrl: 'https://github.com/acme/web/pull/4',
      branch: 'cursor/logout',
    });
    expect(applied.status).toBe('pr_ready');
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

  it('redacts bearer and Collabute MCP tokens from launch errors', () => {
    expect(
      sanitizeImplementationError('Authorization: Bearer clbt_pat_abc.secret failed'),
    ).toBe('Authorization: Bearer [redacted] failed');
    expect(sanitizeImplementationError('token leaked clbt_pat_abc.def-ghi')).toBe(
      'token leaked clbt_pat_[redacted]',
    );
  });
});
