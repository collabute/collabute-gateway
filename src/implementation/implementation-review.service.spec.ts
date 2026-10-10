import { BadRequestException } from '@nestjs/common';
import { ImplementationReviewService } from './implementation-review.service';
import type { ImplementationRun } from '@/database/schema';

function run(overrides: Partial<ImplementationRun> = {}): ImplementationRun {
  return {
    id: 'run_1',
    organizationId: 'org_1',
    taskId: 'task_1',
    proposalId: 'prop_1',
    provider: 'cursor',
    externalRunId: 'bc-1',
    agentUrl: 'https://cursor.com/agents/bc-1',
    repoFullName: 'acme/web',
    promptSnapshot: 'Implement it',
    status: 'in_review',
    branch: 'cursor/logout',
    prUrl: 'https://github.com/acme/web/pull/4',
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

describe('ImplementationReviewService', () => {
  it('returns GitHub PR fields for GET review and nulls when GitHub fails', async () => {
    const inReview = run();
    const githubApp = {
      getPullRequest: jest.fn().mockResolvedValue({
        title: 'Fix logout',
        body: 'Please review this PR',
        changedFiles: 3,
        additions: 12,
        deletions: 4,
        headSha: 'abc123',
      }),
      listCheckRuns: jest
        .fn()
        .mockResolvedValue([{ name: 'ci', conclusion: 'success' }]),
    };
    const service = new ImplementationReviewService(
      { db: {} } as never,
      { requireRun: jest.fn().mockResolvedValue(inReview) } as never,
      { create: jest.fn() } as never,
      { pack: jest.fn() } as never,
      githubApp as never,
      { notifyTracker: jest.fn() } as never,
    );

    await expect(service.getReview('org_1', 'run_1')).resolves.toEqual({
      runId: 'run_1',
      status: 'in_review',
      prUrl: 'https://github.com/acme/web/pull/4',
      agentUrl: 'https://cursor.com/agents/bc-1',
      repoFullName: 'acme/web',
      branch: 'cursor/logout',
      available: true,
      unavailableReason: null,
      title: 'Fix logout',
      summary: 'Please review this PR',
      filesChanged: 3,
      additions: 12,
      deletions: 4,
      ci: [{ name: 'ci', conclusion: 'success' }],
    });

    githubApp.getPullRequest.mockRejectedValueOnce(new Error('GitHub down'));
    await expect(service.getReview('org_1', 'run_1')).resolves.toEqual({
      runId: 'run_1',
      status: 'in_review',
      prUrl: 'https://github.com/acme/web/pull/4',
      agentUrl: 'https://cursor.com/agents/bc-1',
      repoFullName: 'acme/web',
      branch: 'cursor/logout',
      available: false,
      unavailableReason: 'GitHub review data is unavailable.',
      title: null,
      summary: null,
      filesChanged: null,
      additions: null,
      deletions: null,
      ci: [],
    });
  });

  it('accepts a run without merging and moves the tracker to Done', async () => {
    const inReview = run();
    const delivered = { ...inReview, status: 'delivered' as const };
    const notifyTracker = jest.fn().mockResolvedValue(undefined);
    const create = jest.fn();
    const service = new ImplementationReviewService(
      {
        db: {
          update: jest.fn().mockReturnValue({
            set: jest.fn().mockReturnValue({
              where: jest.fn().mockReturnValue({
                returning: jest.fn().mockResolvedValue([delivered]),
              }),
            }),
          }),
        },
      } as never,
      { requireRun: jest.fn().mockResolvedValue(inReview) } as never,
      { create } as never,
      { pack: jest.fn() } as never,
      {
        getPullRequest: jest.fn().mockResolvedValue({
          title: 'Fix logout',
          body: 'Ready',
          changedFiles: 1,
          additions: 2,
          deletions: 1,
          headSha: 'abc123',
        }),
        listCheckRuns: jest.fn().mockResolvedValue([]),
      } as never,
      { notifyTracker } as never,
    );

    const result = await service.submitReview({
      organizationId: 'org_1',
      userId: 'user_1',
      runId: 'run_1',
      action: 'accept',
    });

    expect(result.run.status).toBe('delivered');
    expect(result.proposal).toBeNull();
    expect(create).not.toHaveBeenCalled();
    expect(notifyTracker).toHaveBeenCalledWith(delivered, {
      comment: 'Implementation accepted: https://github.com/acme/web/pull/4',
      status: 'Done',
    });
  });

  it('request_changes creates a pending follow-up proposal and does not launch', async () => {
    const supersedePendingProposals = jest.fn().mockResolvedValue(undefined);
    const inReview = run();
    const requested = { ...inReview, status: 'changes_requested' as const };
    const create = jest.fn().mockResolvedValue({ id: 'prop_2', status: 'pending' });
    const pack = jest.fn().mockResolvedValue({
      prompt: 'Implement this task in acme/web',
    });
    const notifyTracker = jest.fn().mockResolvedValue(undefined);
    const service = new ImplementationReviewService(
      {
        db: {
          update: jest.fn().mockReturnValue({
            set: jest.fn().mockReturnValue({
              where: jest.fn().mockReturnValue({
                returning: jest.fn().mockResolvedValue([requested]),
              }),
            }),
          }),
        },
      } as never,
      {
        requireRun: jest.fn().mockResolvedValue(inReview),
        findPendingProposal: jest.fn().mockResolvedValue(null),
        supersedePendingProposals,
      } as never,
      { create } as never,
      { pack } as never,
      { getPullRequest: jest.fn(), listCheckRuns: jest.fn() } as never,
      { notifyTracker } as never,
    );

    const result = await service.submitReview({
      organizationId: 'org_1',
      userId: 'user_1',
      runId: 'run_1',
      action: 'request_changes',
      note: 'Add a test',
    });

    expect(result.run.status).toBe('changes_requested');
    expect(result.proposal).toEqual(
      expect.objectContaining({
        proposalId: 'prop_2',
        status: 'pending',
        autoApproved: false,
        actionType: 'launch_implementation',
      }),
    );
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'coding_agent',
        actionType: 'launch_implementation',
        payload: expect.objectContaining({
          followUp: true,
          sessionAgentId: 'bc-1',
          agentUrl: 'https://cursor.com/agents/bc-1',
          prUrl: 'https://github.com/acme/web/pull/4',
          prompt: expect.stringContaining('Add a test'),
        }),
      }),
    );
    // The note must not be dropped in favor of an older pending proposal.
    expect(supersedePendingProposals).toHaveBeenCalledWith('org_1', 'task_1', 'user_1');
    expect(notifyTracker).toHaveBeenCalledWith(
      requested,
      expect.objectContaining({
        comment: 'Changes requested on implementation: Add a test',
      }),
    );
  });

  it('rejects review on a running run', async () => {
    const service = new ImplementationReviewService(
      { db: {} } as never,
      { requireRun: jest.fn().mockResolvedValue(run({ status: 'running' })) } as never,
      { create: jest.fn() } as never,
      { pack: jest.fn() } as never,
      { getPullRequest: jest.fn(), listCheckRuns: jest.fn() } as never,
      { notifyTracker: jest.fn() } as never,
    );

    await expect(
      service.submitReview({
        organizationId: 'org_1',
        userId: 'user_1',
        runId: 'run_1',
        action: 'accept',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('does not accept when GitHub review evidence is unavailable', async () => {
    const update = jest.fn();
    const service = new ImplementationReviewService(
      { db: { update } } as never,
      { requireRun: jest.fn().mockResolvedValue(run()) } as never,
      { create: jest.fn() } as never,
      { pack: jest.fn() } as never,
      {
        getPullRequest: jest.fn().mockRejectedValue(new Error('GitHub down')),
        listCheckRuns: jest.fn(),
      } as never,
      { notifyTracker: jest.fn() } as never,
    );

    await expect(
      service.submitReview({
        organizationId: 'org_1',
        userId: 'user_1',
        runId: 'run_1',
        action: 'accept',
      }),
    ).rejects.toThrow('GitHub review data is unavailable');
    expect(update).not.toHaveBeenCalled();
  });

  it('turns a human PR comment into changes_requested and one pending proposal', async () => {
    const inReview = run();
    const requested = { ...inReview, status: 'changes_requested' as const };
    const create = jest.fn().mockResolvedValue({ id: 'prop_9', status: 'pending' });
    const findPendingProposal = jest.fn().mockResolvedValue(null);
    const update = jest.fn().mockReturnValue({
      set: jest.fn().mockReturnValue({
        where: jest.fn().mockReturnValue({
          returning: jest.fn().mockResolvedValue([requested]),
        }),
      }),
    });

    const service = new ImplementationReviewService(
      {
        db: {
          select: jest
            .fn()
            .mockReturnValueOnce({
              from: jest.fn().mockReturnValue({
                where: jest.fn().mockReturnValue({
                  limit: jest.fn().mockResolvedValue([{ organizationId: 'org_1' }]),
                }),
              }),
            })
            .mockReturnValueOnce({
              from: jest.fn().mockReturnValue({
                where: jest.fn().mockReturnValue({
                  orderBy: jest.fn().mockResolvedValue([inReview]),
                }),
              }),
            })
            .mockReturnValueOnce({
              from: jest.fn().mockReturnValue({
                where: jest.fn().mockReturnValue({
                  limit: jest.fn().mockResolvedValue([{ userId: 'user_1' }]),
                }),
              }),
            }),
          update,
        },
      } as never,
      {
        findPendingProposal,
        requireRun: jest.fn().mockResolvedValue(requested),
      } as never,
      { create } as never,
      { pack: jest.fn() } as never,
      { getPullRequest: jest.fn(), listCheckRuns: jest.fn() } as never,
      { notifyTracker: jest.fn() } as never,
    );

    await service.handleGithubIssueComment({
      action: 'created',
      installation: { id: 42 },
      repository: { full_name: 'acme/web' },
      issue: {
        pull_request: { html_url: 'https://github.com/acme/web/pull/4' },
      },
      comment: {
        body: 'Please add a test',
        user: { login: 'ada', type: 'User' },
      },
    });

    expect(update).toHaveBeenCalled();
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user_1',
        payload: expect.objectContaining({
          followUp: true,
          sessionAgentId: 'bc-1',
          prompt: expect.stringContaining('Please add a test'),
        }),
      }),
    );
  });

  it('keeps feedback received while a follow-up run is active', async () => {
    const active = run({ id: 'run_2', status: 'running', proposalId: 'prop_2' });
    const create = jest.fn().mockResolvedValue({ id: 'prop_3', status: 'pending' });
    const update = jest.fn();
    const service = new ImplementationReviewService(
      {
        db: {
          select: jest
            .fn()
            .mockReturnValueOnce({
              from: jest.fn().mockReturnValue({
                where: jest.fn().mockReturnValue({
                  limit: jest.fn().mockResolvedValue([{ organizationId: 'org_1' }]),
                }),
              }),
            })
            .mockReturnValueOnce({
              from: jest.fn().mockReturnValue({
                where: jest.fn().mockReturnValue({
                  orderBy: jest.fn().mockResolvedValue([active]),
                }),
              }),
            })
            .mockReturnValueOnce({
              from: jest.fn().mockReturnValue({
                where: jest.fn().mockReturnValue({
                  limit: jest.fn().mockResolvedValue([{ userId: 'user_1' }]),
                }),
              }),
            }),
          update,
        },
      } as never,
      {
        findPendingProposal: jest.fn().mockResolvedValue(null),
        requireRun: jest.fn().mockResolvedValue(active),
      } as never,
      { create } as never,
      { pack: jest.fn() } as never,
      { getPullRequest: jest.fn(), listCheckRuns: jest.fn() } as never,
      { notifyTracker: jest.fn() } as never,
    );

    await service.handleGithubIssueComment({
      action: 'created',
      installation: { id: 42 },
      repository: { full_name: 'acme/web' },
      issue: {
        pull_request: { html_url: 'https://github.com/acme/web/pull/4' },
      },
      comment: {
        body: 'Please also cover retries',
        user: { login: 'ada', type: 'User' },
      },
    });

    expect(update).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          sessionAgentId: 'bc-1',
          prompt: expect.stringContaining('Please also cover retries'),
        }),
      }),
    );
  });

  it('does not create a second pending proposal for the same task', async () => {
    const requested = run({ status: 'changes_requested' });
    const create = jest.fn();
    const service = new ImplementationReviewService(
      {
        db: {
          select: jest
            .fn()
            .mockReturnValueOnce({
              from: jest.fn().mockReturnValue({
                where: jest.fn().mockReturnValue({
                  limit: jest.fn().mockResolvedValue([{ organizationId: 'org_1' }]),
                }),
              }),
            })
            .mockReturnValueOnce({
              from: jest.fn().mockReturnValue({
                where: jest.fn().mockReturnValue({
                  orderBy: jest.fn().mockResolvedValue([requested]),
                }),
              }),
            })
            .mockReturnValueOnce({
              from: jest.fn().mockReturnValue({
                where: jest.fn().mockReturnValue({
                  limit: jest.fn().mockResolvedValue([{ userId: 'user_1' }]),
                }),
              }),
            }),
          update: jest.fn().mockReturnValue({
            set: jest.fn().mockReturnValue({
              where: jest.fn().mockReturnValue({
                returning: jest.fn().mockResolvedValue([requested]),
              }),
            }),
          }),
        },
      } as never,
      {
        findPendingProposal: jest.fn().mockResolvedValue({
          proposalId: 'prop_existing',
          status: 'pending',
        }),
      } as never,
      { create } as never,
      { pack: jest.fn() } as never,
      { getPullRequest: jest.fn(), listCheckRuns: jest.fn() } as never,
      { notifyTracker: jest.fn() } as never,
    );

    await service.handleGithubIssueComment({
      action: 'created',
      installation: { id: 42 },
      repository: { full_name: 'acme/web' },
      issue: {
        pull_request: { html_url: 'https://github.com/acme/web/pull/4' },
      },
      comment: {
        body: 'Another comment',
        user: { login: 'ada', type: 'User' },
      },
    });

    expect(create).not.toHaveBeenCalled();
  });

  it('ignores bot issue comments', async () => {
    const select = jest.fn();
    const service = new ImplementationReviewService(
      { db: { select } } as never,
      { findPendingProposal: jest.fn() } as never,
      { create: jest.fn() } as never,
      { pack: jest.fn() } as never,
      { getPullRequest: jest.fn(), listCheckRuns: jest.fn() } as never,
      { notifyTracker: jest.fn() } as never,
    );

    await service.handleGithubIssueComment({
      action: 'created',
      installation: { id: 42 },
      repository: { full_name: 'acme/web' },
      issue: {
        pull_request: { html_url: 'https://github.com/acme/web/pull/4' },
      },
      comment: {
        body: 'Automated note',
        user: { login: 'cursor[bot]', type: 'Bot' },
      },
    });

    expect(select).not.toHaveBeenCalled();
  });
});
