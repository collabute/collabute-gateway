import {
  ImplementationLaunchService,
  parseLaunchPayload,
} from './implementation-launch.service';

const silentTracker = { notifyTracker: jest.fn().mockResolvedValue(undefined) };

describe('ImplementationLaunchService.launchApprovedProposal', () => {
  beforeEach(() => {
    silentTracker.notifyTracker.mockClear();
  });

  it('does not launch a proposal that is still pending', async () => {
    const launch = jest.fn();
    const service = new ImplementationLaunchService(
      {
        db: {
          select: jest.fn().mockReturnValue({
            from: jest.fn().mockReturnValue({
              where: jest.fn().mockReturnValue({
                limit: jest.fn().mockResolvedValue([
                  {
                    id: 'prop_1',
                    actionType: 'launch_implementation',
                    status: 'pending',
                    payload: {},
                  },
                ]),
              }),
            }),
          }),
        },
      } as never,
      { get: () => ({ acceptsMcpServers: true, launch }) } as never,
      { decrypt: jest.fn() } as never,
      { createToken: jest.fn() } as never,
      { resolveMcpUrl: jest.fn() } as never,
      silentTracker as never,
    );

    await expect(
      service.launchApprovedProposal({ proposalId: 'prop_1', organizationId: 'org_1' }),
    ).resolves.toEqual({ runId: '', skipped: true });
    expect(launch).not.toHaveBeenCalled();
    expect(silentTracker.notifyTracker).not.toHaveBeenCalled();
  });

  it('does not re-dispatch after the vendor run id is already stored', async () => {
    const launch = jest.fn();
    const service = new ImplementationLaunchService(
      {
        db: {
          select: jest
            .fn()
            .mockReturnValueOnce({
              from: jest.fn().mockReturnValue({
                where: jest.fn().mockReturnValue({
                  limit: jest.fn().mockResolvedValue([
                    {
                      id: 'prop_1',
                      actionType: 'launch_implementation',
                      status: 'approved',
                      payload: {},
                    },
                  ]),
                }),
              }),
            })
            .mockReturnValueOnce({
              from: jest.fn().mockReturnValue({
                where: jest.fn().mockReturnValue({
                  orderBy: jest.fn().mockReturnValue({
                    limit: jest.fn().mockResolvedValue([
                      { id: 'run_1', status: 'failed', externalRunId: 'ext_1' },
                    ]),
                  }),
                }),
              }),
            }),
        },
      } as never,
      { get: () => ({ acceptsMcpServers: true, launch }) } as never,
      { decrypt: jest.fn() } as never,
      { createToken: jest.fn() } as never,
      { resolveMcpUrl: jest.fn() } as never,
      silentTracker as never,
    );

    await expect(
      service.launchApprovedProposal({ proposalId: 'prop_1', organizationId: 'org_1' }),
    ).resolves.toEqual({ runId: 'run_1', skipped: true });
    expect(launch).not.toHaveBeenCalled();
    expect(silentTracker.notifyTracker).not.toHaveBeenCalled();
  });

  it('reuses an existing queued run and does not launch again when vendor id is present', async () => {
    const launch = jest.fn();
    const service = new ImplementationLaunchService(
      {
        db: {
          select: jest
            .fn()
            .mockReturnValueOnce({
              from: jest.fn().mockReturnValue({
                where: jest.fn().mockReturnValue({
                  limit: jest.fn().mockResolvedValue([
                    {
                      id: 'prop_1',
                      actionType: 'launch_implementation',
                      status: 'approved',
                      payload: {},
                    },
                  ]),
                }),
              }),
            })
            .mockReturnValueOnce({
              from: jest.fn().mockReturnValue({
                where: jest.fn().mockReturnValue({
                  orderBy: jest.fn().mockReturnValue({
                    limit: jest.fn().mockResolvedValue([
                      { id: 'run_1', status: 'queued', externalRunId: 'ext_1' },
                    ]),
                  }),
                }),
              }),
            }),
        },
      } as never,
      { get: () => ({ acceptsMcpServers: true, launch }) } as never,
      { decrypt: jest.fn() } as never,
      { createToken: jest.fn() } as never,
      { resolveMcpUrl: jest.fn() } as never,
      silentTracker as never,
    );

    await expect(
      service.launchApprovedProposal({ proposalId: 'prop_1', organizationId: 'org_1' }),
    ).resolves.toEqual({ runId: 'run_1', skipped: true });
    expect(launch).not.toHaveBeenCalled();
    expect(silentTracker.notifyTracker).not.toHaveBeenCalled();
  });

  it('follows up on a Cursor session instead of launching a new agent', async () => {
    const launch = jest.fn();
    const followUp = jest.fn().mockResolvedValue({
      externalRunId: 'bc-1',
      agentUrl: 'https://cursor.com/agents/bc-1',
    });
    const update = jest.fn().mockReturnValue({
      set: jest.fn().mockReturnValue({
        where: jest.fn().mockResolvedValue(undefined),
      }),
    });
    const insert = jest.fn().mockReturnValue({
      values: jest.fn().mockReturnValue({
        returning: jest.fn().mockResolvedValue([
          { id: 'run_2', status: 'queued', externalRunId: null },
        ]),
      }),
    });

    const createToken = jest.fn().mockResolvedValue({ token: 'clbt_pat_fresh' });

    const service = new ImplementationLaunchService(
      {
        db: {
          select: jest
            .fn()
            .mockReturnValueOnce({
              from: jest.fn().mockReturnValue({
                where: jest.fn().mockReturnValue({
                  limit: jest.fn().mockResolvedValue([
                    {
                      id: 'prop_2',
                      userId: 'user_1',
                      actionType: 'launch_implementation',
                      status: 'approved',
                      payload: {
                        taskId: 'task_1',
                        provider: 'cursor',
                        repoFullName: 'acme/web',
                        baseBranch: 'cursor/logout',
                        prompt: 'Address review comments',
                        followUp: true,
                        sessionAgentId: 'bc-1',
                        agentUrl: 'https://cursor.com/agents/bc-1',
                        prUrl: 'https://github.com/acme/web/pull/4',
                      },
                    },
                  ]),
                }),
              }),
            })
            .mockReturnValueOnce({
              from: jest.fn().mockReturnValue({
                where: jest.fn().mockReturnValue({
                  orderBy: jest.fn().mockReturnValue({
                    limit: jest.fn().mockResolvedValue([]),
                  }),
                }),
              }),
            })
            .mockReturnValueOnce({
              from: jest.fn().mockReturnValue({
                where: jest.fn().mockReturnValue({
                  orderBy: jest.fn().mockReturnValue({
                    limit: jest.fn().mockResolvedValue([{ encryptedApiKey: 'enc' }]),
                  }),
                }),
              }),
            }),
          insert,
          update,
        },
      } as never,
      { get: () => ({ acceptsMcpServers: true, launch, followUp }) } as never,
      { decrypt: jest.fn().mockReturnValue('api-key') } as never,
      { createToken } as never,
      { resolveMcpUrl: jest.fn().mockReturnValue('https://api.collabute.ai/api/mcp') } as never,
      silentTracker as never,
    );

    await expect(
      service.launchApprovedProposal({ proposalId: 'prop_2', organizationId: 'org_1' }),
    ).resolves.toEqual({ runId: 'run_2' });
    expect(silentTracker.notifyTracker).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'run_2' }),
      { status: 'In Progress' },
    );
    expect(followUp).toHaveBeenCalledWith(
      'api-key',
      'bc-1',
      expect.objectContaining({
        prompt: 'Address review comments',
        prUrl: 'https://github.com/acme/web/pull/4',
        mcpServers: [
          {
            name: 'collabute',
            url: 'https://api.collabute.ai/api/mcp',
            headers: { Authorization: 'Bearer clbt_pat_fresh' },
          },
        ],
      }),
    );
    expect(launch).not.toHaveBeenCalled();
    expect(createToken).toHaveBeenCalledWith('user_1', 'org_1', {
      name: 'Implementation agent',
      expiresInDays: 1,
      scopes: expect.arrayContaining(['write:propose', 'notify:write']),
    });
  });

  it('still returns the run when tracker In Progress fails', async () => {
    const launch = jest.fn().mockResolvedValue({
      externalRunId: 'ext_9',
      agentUrl: 'https://cursor.com/agents/ext_9',
    });
    const failingTracker = { notifyTracker: jest.fn().mockRejectedValue(new Error('4xx')) };
    const service = new ImplementationLaunchService(
      {
        db: {
          select: jest
            .fn()
            .mockReturnValueOnce({
              from: jest.fn().mockReturnValue({
                where: jest.fn().mockReturnValue({
                  limit: jest.fn().mockResolvedValue([
                    {
                      id: 'prop_3',
                      userId: 'user_1',
                      actionType: 'launch_implementation',
                      status: 'approved',
                      payload: {
                        taskId: 'task_1',
                        provider: 'cursor',
                        repoFullName: 'acme/web',
                        baseBranch: 'develop',
                        prompt: 'Implement logout',
                      },
                    },
                  ]),
                }),
              }),
            })
            .mockReturnValueOnce({
              from: jest.fn().mockReturnValue({
                where: jest.fn().mockReturnValue({
                  orderBy: jest.fn().mockReturnValue({
                    limit: jest.fn().mockResolvedValue([]),
                  }),
                }),
              }),
            })
            .mockReturnValueOnce({
              from: jest.fn().mockReturnValue({
                where: jest.fn().mockReturnValue({
                  orderBy: jest.fn().mockReturnValue({
                    limit: jest.fn().mockResolvedValue([{ encryptedApiKey: 'enc' }]),
                  }),
                }),
              }),
            }),
          insert: jest.fn().mockReturnValue({
            values: jest.fn().mockReturnValue({
              returning: jest.fn().mockResolvedValue([
                { id: 'run_3', status: 'queued', externalRunId: null },
              ]),
            }),
          }),
          update: jest.fn().mockReturnValue({
            set: jest.fn().mockReturnValue({
              where: jest.fn().mockResolvedValue(undefined),
            }),
          }),
        },
      } as never,
      { get: () => ({ acceptsMcpServers: true, launch, followUp: jest.fn() }) } as never,
      { decrypt: jest.fn().mockReturnValue('api-key') } as never,
      { createToken: jest.fn() } as never,
      { resolveMcpUrl: jest.fn().mockReturnValue(null) } as never,
      failingTracker as never,
    );

    await expect(
      service.launchApprovedProposal({ proposalId: 'prop_3', organizationId: 'org_1' }),
    ).resolves.toEqual({ runId: 'run_3' });
    expect(failingTracker.notifyTracker).toHaveBeenCalled();
  });
});

describe('parseLaunchPayload', () => {
  const valid = {
    taskId: 'task_1',
    provider: 'cursor',
    repoFullName: 'acme/web',
    baseBranch: 'develop',
    prompt: 'Implement logout',
  };

  it('accepts every coding agent provider and rejects unknown ones', () => {
    expect(parseLaunchPayload({ ...valid, provider: 'tembo' }).provider).toBe('tembo');
    expect(parseLaunchPayload({ ...valid, provider: 'devin' }).provider).toBe('devin');
    expect(() => parseLaunchPayload({ ...valid, provider: 'copilot' })).toThrow(/provider/);
  });

    it('requires an explicit baseBranch', () => {
    expect(() => parseLaunchPayload({ ...valid, baseBranch: undefined })).toThrow(/baseBranch/);
    expect(() => parseLaunchPayload({ ...valid, baseBranch: 'main' })).not.toThrow();
  });

  it('does not default a missing branch to main', () => {
    expect(() =>
      parseLaunchPayload({
        taskId: 'task_1',
        provider: 'cursor',
        repoFullName: 'acme/web',
        prompt: 'Implement logout',
      }),
    ).toThrow(/baseBranch/);
  });

  it('reads sessionAgentId and agentUrl for a durable follow-up', () => {
    expect(
      parseLaunchPayload({
        ...valid,
        followUp: true,
        sessionAgentId: 'bc-1',
        agentUrl: 'https://cursor.com/agents/bc-1',
      }),
    ).toEqual(
      expect.objectContaining({
        followUp: true,
        sessionAgentId: 'bc-1',
        agentUrl: 'https://cursor.com/agents/bc-1',
      }),
    );
  });
});
