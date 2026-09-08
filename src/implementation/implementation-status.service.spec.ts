import { ImplementationStatusService } from './implementation-status.service';

describe('ImplementationStatusService', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('notifies Linear and Slack once when a poll first sees a PR URL', async () => {
    const run = {
      id: 'run_1',
      organizationId: 'org_1',
      taskId: 'task_1',
      proposalId: 'prop_1',
      provider: 'cursor' as const,
      externalRunId: 'ext_1',
      repoFullName: 'acme/web',
      promptSnapshot: 'Implement it',
      status: 'running' as const,
      branch: 'main',
      prUrl: null,
      error: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const update = jest.fn().mockReturnValue({
      set: jest.fn().mockReturnValue({
        where: jest.fn().mockReturnValue({
          returning: jest.fn().mockResolvedValue([{ id: 'run_1' }]),
        }),
      }),
    });

    const drizzle = {
      db: {
        select: jest
          .fn()
          .mockReturnValueOnce({
            from: jest.fn().mockReturnValue({
              where: jest.fn().mockResolvedValue([run]),
            }),
          })
          .mockReturnValueOnce({
            from: jest.fn().mockReturnValue({
              where: jest.fn().mockReturnValue({
                orderBy: jest.fn().mockReturnValue({
                  limit: jest.fn().mockResolvedValue([
                    { encryptedApiKey: 'enc', provider: 'cursor', isDefault: true },
                  ]),
                }),
              }),
            }),
          })
          .mockReturnValueOnce({
            from: jest.fn().mockReturnValue({
              where: jest.fn().mockReturnValue({
                limit: jest.fn().mockResolvedValue([
                  {
                    id: 'ext_task_1',
                    providerType: 'LINEAR',
                    externalId: 'lin_1',
                    providerMetadata: { stateId: 'state_1' },
                  },
                ]),
              }),
            }),
          })
          .mockReturnValueOnce({
            from: jest.fn().mockReturnValue({
              where: jest.fn().mockReturnValue({
                limit: jest.fn().mockResolvedValue([{ userId: 'user_1', payload: {} }]),
              }),
            }),
          })
          .mockReturnValueOnce({
            from: jest.fn().mockReturnValue({
              where: jest.fn().mockReturnValue({
                limit: jest.fn().mockResolvedValue([
                  {
                    id: 'ext_task_1',
                    providerType: 'LINEAR',
                    externalId: 'lin_1',
                    providerMetadata: { stateId: 'state_1' },
                  },
                ]),
              }),
            }),
          }),
        update,
      },
    };

    const fetchMock = jest.fn().mockResolvedValue({ ok: true });
    global.fetch = fetchMock as unknown as typeof fetch;

    const service = new ImplementationStatusService(
      drizzle as never,
      {
        get: () => ({
          getStatus: jest.fn().mockResolvedValue({
            status: 'awaiting_pr',
            prUrl: 'https://github.com/acme/web/pull/4',
            branch: 'cursor/logout',
          }),
        }),
      } as never,
      { decrypt: jest.fn().mockReturnValue('api-key') } as never,
      {
        get: jest.fn((key: string) => {
          if (key === 'TASK_SERVICE_URL') return 'http://task.test';
          if (key === 'COMMUNICATION_SERVICE_URL') return 'http://comm.test';
          if (key === 'INTERNAL_SERVICE_KEY') return 'internal-secret';
          return undefined;
        }),
      } as never,
    );

    const result = await service.pollActiveRuns();
    expect(result).toEqual({ polled: 1, becameReady: 1 });
    expect(update).toHaveBeenCalledTimes(2);
    // The call-count assertion above guarantees a second result exists.
    const secondSet = (update.mock.results[1].value as { set: jest.Mock }).set;
    expect(secondSet).toHaveBeenCalledWith({
      providerMetadata: {
        stateId: 'state_1',
        prUrl: 'https://github.com/acme/web/pull/4',
        implementationRunId: 'run_1',
        implementationBranch: 'cursor/logout',
      },
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'http://task.test/internal/linear/issues/lin_1',
      expect.objectContaining({
        method: 'PATCH',
        headers: expect.objectContaining({
          'x-internal-service-key': 'internal-secret',
          'x-organization-id': 'org_1',
        }),
      }),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      'http://comm.test/internal/slack/dm',
      expect.objectContaining({
        method: 'POST',
      }),
    );
    // notifySlack and commentOnTask race via Promise.allSettled — find by URL, not call order.
    const slackCall = fetchMock.mock.calls.find(([url]) => url === 'http://comm.test/internal/slack/dm');
    const slackBody = JSON.parse(slackCall?.[1]?.body as string) as {
      userId: string;
      text: string;
    };
    expect(slackBody.userId).toBe('user_1');
    expect(slackBody.text).toContain('https://github.com/acme/web/pull/4');
  });

  it('updates a matching run from a GitHub pull_request webhook', async () => {
    const run = {
      id: 'run_1',
      organizationId: 'org_1',
      taskId: 'task_1',
      proposalId: 'prop_1',
      provider: 'cursor' as const,
      externalRunId: 'ext_1',
      repoFullName: 'acme/web',
      promptSnapshot: 'Implement it',
      status: 'awaiting_pr' as const,
      branch: 'cursor/logout',
      prUrl: null,
      error: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const update = jest.fn().mockReturnValue({
      set: jest.fn().mockReturnValue({
        where: jest.fn().mockReturnValue({
          returning: jest.fn().mockResolvedValue([{ id: 'run_1' }]),
        }),
      }),
    });

    const drizzle = {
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
                orderBy: jest.fn().mockResolvedValue([run]),
              }),
            }),
          })
          .mockReturnValueOnce({
            from: jest.fn().mockReturnValue({
              where: jest.fn().mockReturnValue({
                limit: jest.fn().mockResolvedValue([]),
              }),
            }),
          })
          .mockReturnValueOnce({
            from: jest.fn().mockReturnValue({
              where: jest.fn().mockReturnValue({
                limit: jest.fn().mockResolvedValue([{ userId: 'user_1', payload: {} }]),
              }),
            }),
          })
          .mockReturnValueOnce({
            from: jest.fn().mockReturnValue({
              where: jest.fn().mockReturnValue({
                limit: jest.fn().mockResolvedValue([]),
              }),
            }),
          }),
        update,
      },
    };

    const fetchMock = jest.fn().mockResolvedValue({ ok: true });
    global.fetch = fetchMock as unknown as typeof fetch;

    const service = new ImplementationStatusService(
      drizzle as never,
      { get: jest.fn() } as never,
      { decrypt: jest.fn() } as never,
      {
        get: jest.fn((key: string) => {
          if (key === 'COMMUNICATION_SERVICE_URL') return 'http://comm.test';
          if (key === 'INTERNAL_SERVICE_KEY') return 'internal-secret';
          return undefined;
        }),
      } as never,
    );

    await service.handleGithubPullRequest({
      action: 'opened',
      installation: { id: 42 },
      repository: { full_name: 'acme/web' },
      pull_request: {
        html_url: 'https://github.com/acme/web/pull/4',
        head: { ref: 'cursor/logout' },
      },
    });

    expect(update).toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledWith(
      'http://comm.test/internal/slack/dm',
      expect.objectContaining({ method: 'POST' }),
    );
  });
});
