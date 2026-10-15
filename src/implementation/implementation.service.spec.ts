import { BadRequestException, ConflictException } from '@nestjs/common';
import { ImplementationService } from './implementation.service';

describe('ImplementationService.createProposal', () => {
  let supersede: jest.SpyInstance;

  beforeEach(() => {
    supersede = jest
      .spyOn(ImplementationService.prototype, 'supersedePendingProposals')
      .mockResolvedValue(undefined);
  });

  afterEach(() => {
    supersede.mockRestore();
  });

  it('does not auto-approve and creates a launch_implementation proposal', async () => {
    const create = jest.fn().mockResolvedValue({ id: 'prop_1', status: 'pending' });
    const service = new ImplementationService(
      { db: {} } as never,
      {
        pack: jest.fn().mockResolvedValue({
          task: { id: 'task_1', externalUrl: null, meetingId: null },
          repoFullName: 'acme/web',
          baseBranch: 'main',
          preferredProvider: 'cursor',
          prompt: 'Implement logout\nDo not merge',
        }),
      } as never,
      { create } as never,
      { get: jest.fn() } as never,
      { decrypt: jest.fn() } as never,
    );

    const result = await service.createProposal({
      taskId: 'task_1',
      organizationId: 'org_1',
      userId: 'user_1',
    });

    expect(result.autoApproved).toBe(false);
    expect(result.status).toBe('pending');
    expect(result.proposalId).toBe('prop_1');
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'coding_agent',
        actionType: 'launch_implementation',
        payload: expect.objectContaining({
          provider: 'cursor',
          repoFullName: 'acme/web',
        }),
      }),
    );
  });

  it('refuses an agent the user may not use, even when the repo binding prefers it', async () => {
    const create = jest.fn();
    const service = new ImplementationService(
      { db: {} } as never,
      {
        pack: jest.fn().mockResolvedValue({
          task: { id: 'task_1', externalUrl: null, meetingId: null },
          repoFullName: 'acme/web',
          baseBranch: 'main',
          preferredProvider: 'cursor',
          prompt: 'Implement logout',
        }),
      } as never,
      { create } as never,
      { get: jest.fn() } as never,
      { decrypt: jest.fn() } as never,
    );

    await expect(
      service.createProposal({
        taskId: 'task_1',
        organizationId: 'org_1',
        userId: 'user_1',
        allowedProviders: ['devin'],
      }),
    ).rejects.toThrow('You do not have access to Cursor');
    expect(create).not.toHaveBeenCalled();
  });

  it('defaults to a connected agent the user may use, not the org default', async () => {
    const create = jest.fn().mockResolvedValue({ id: 'prop_1', status: 'pending' });
    const service = new ImplementationService(
      {
        db: {
          select: jest.fn().mockReturnValue({
            from: jest.fn().mockReturnValue({
              where: jest.fn().mockResolvedValue([
                { provider: 'cursor', isDefault: true, validatedAt: new Date(), lastError: null },
                { provider: 'devin', isDefault: false, validatedAt: new Date(), lastError: null },
              ]),
            }),
          }),
        },
      } as never,
      {
        pack: jest.fn().mockResolvedValue({
          task: { id: 'task_1', externalUrl: null, meetingId: null },
          repoFullName: 'acme/web',
          baseBranch: 'main',
          preferredProvider: null,
          prompt: 'Implement logout',
        }),
      } as never,
      { create } as never,
      { get: jest.fn() } as never,
      { decrypt: jest.fn() } as never,
    );

    await service.createProposal({
      taskId: 'task_1',
      organizationId: 'org_1',
      userId: 'user_1',
      allowedProviders: ['devin'],
    });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ payload: expect.objectContaining({ provider: 'devin' }) }),
    );
  });

  it('surfaces a missing-repo error from the packager', async () => {
    const service = new ImplementationService(
      { db: {} } as never,
      {
        pack: jest.fn().mockRejectedValue(
          new BadRequestException(
            'No repository specified. Pass `repo` as owner/name (or a GitHub URL), or create a repo binding for this organization. Collabute will not guess a repository.',
          ),
        ),
      } as never,
      { create: jest.fn() } as never,
      { get: jest.fn() } as never,
      { decrypt: jest.fn() } as never,
    );

    await expect(
      service.createProposal({
        taskId: 'task_1',
        organizationId: 'org_1',
        userId: 'user_1',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('reuses the existing PR and branch for a follow-up proposal', async () => {
    const create = jest.fn().mockResolvedValue({ id: 'prop_2', status: 'pending' });
    const pack = jest.fn().mockResolvedValue({
      task: { id: 'task_1', externalUrl: null, meetingId: null },
      repoFullName: 'acme/web',
      baseBranch: 'cursor/logout',
      preferredProvider: 'cursor',
      prompt: 'Address review comments on https://github.com/acme/web/pull/4',
    });

    const followUpSelect = {
      from: jest.fn().mockReturnValue({
        where: jest.fn().mockReturnValue({
          orderBy: jest.fn().mockReturnValue({
            limit: jest.fn().mockResolvedValue([
              {
                id: 'run_1',
                repoFullName: 'acme/web',
                branch: 'cursor/logout',
                provider: 'cursor',
                prUrl: 'https://github.com/acme/web/pull/4',
                externalRunId: 'bc-1',
                agentUrl: 'https://cursor.com/agents/bc-1',
              },
            ]),
          }),
        }),
      }),
    };
    const expandSelect = {
      from: jest.fn().mockReturnValue({
        where: jest.fn().mockReturnValue({
          limit: jest.fn().mockResolvedValue([{ id: 'task_1', externalId: 'lin_1', externalKey: 'ENG-1' }]),
        }),
      }),
    };

    const service = new ImplementationService(
      {
        db: {
          select: jest.fn().mockReturnValueOnce(expandSelect).mockReturnValueOnce(followUpSelect),
        },
      } as never,
      { pack } as never,
      { create } as never,
      { get: jest.fn() } as never,
      { decrypt: jest.fn() } as never,
    );

    const result = await service.createProposal({
      taskId: 'ENG-1',
      followUp: true,
      organizationId: 'org_1',
      userId: 'user_1',
    });

    expect(result.proposalId).toBe('prop_2');
    expect(pack).toHaveBeenCalledWith(
      expect.objectContaining({
        repo: 'acme/web',
        branch: 'cursor/logout',
        prUrl: 'https://github.com/acme/web/pull/4',
      }),
    );
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          followUp: true,
          prUrl: 'https://github.com/acme/web/pull/4',
          baseBranch: 'cursor/logout',
          sessionAgentId: 'bc-1',
          agentUrl: 'https://cursor.com/agents/bc-1',
        }),
      }),
    );
  });

  it('returns the latest pending launch_implementation proposal for a task', async () => {
    const runSelect = {
      from: jest.fn().mockReturnValue({
        where: jest.fn().mockReturnValue({
          orderBy: jest.fn().mockResolvedValue([]),
        }),
      }),
    };
    const expandSelect = {
      from: jest.fn().mockReturnValue({
        where: jest.fn().mockReturnValue({
          limit: jest.fn().mockResolvedValue([{ id: 'task_1', externalId: 'lin_1', externalKey: 'ENG-1' }]),
        }),
      }),
    };
    const proposalSelect = {
      from: jest.fn().mockReturnValue({
        where: jest.fn().mockReturnValue({
          orderBy: jest.fn().mockReturnValue({
            limit: jest.fn().mockResolvedValue([
              {
                id: 'prop_9',
                status: 'pending',
                payload: {
                  taskId: 'task_1',
                  provider: 'cursor',
                  repoFullName: 'acme/web',
                  baseBranch: 'develop',
                },
              },
            ]),
          }),
        }),
      }),
    };

    const service = new ImplementationService(
      {
        db: {
          select: jest
            .fn()
            .mockReturnValueOnce(runSelect)
            .mockReturnValueOnce(expandSelect)
            .mockReturnValueOnce(proposalSelect),
        },
      } as never,
      { pack: jest.fn() } as never,
      { create: jest.fn() } as never,
      { get: jest.fn() } as never,
      { decrypt: jest.fn() } as never,
    );

    await expect(service.listForTask('org_1', 'ENG-1')).resolves.toEqual({
      items: [],
      pendingProposal: {
        proposalId: 'prop_9',
        status: 'pending',
        autoApproved: false,
        actionType: 'launch_implementation',
        provider: 'cursor',
        repoFullName: 'acme/web',
        branch: 'develop',
        taskId: 'task_1',
      },
    });
  });

  it('creates a task then proposes when taskId is omitted', async () => {
    const originalFetch = global.fetch;
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ task: { id: 'task_created' } }),
    }) as typeof fetch;

    const create = jest.fn().mockResolvedValue({ id: 'prop_3', status: 'pending' });
    const pack = jest.fn().mockResolvedValue({
      task: { id: 'task_created', externalUrl: null, meetingId: null },
      repoFullName: 'acme/web',
      baseBranch: 'main',
      preferredProvider: 'cursor',
      prompt: 'Add a typecheck command',
    });
    const service = new ImplementationService(
      { db: {} } as never,
      { pack } as never,
      { create } as never,
      { get: jest.fn() } as never,
      { decrypt: jest.fn() } as never,
      {
        get: (key: string) => {
          if (key === 'TASK_SERVICE_URL') return 'http://task.test';
          if (key === 'INTERNAL_SERVICE_KEY') return 'internal-secret';
          return undefined;
        },
      } as never,
    );

    try {
      const result = await service.createProposal({
        title: 'Add typecheck',
        prompt: 'Add a typecheck command',
        organizationId: 'org_1',
        userId: 'user_1',
      });

      expect(global.fetch).toHaveBeenCalledWith(
        'http://task.test/external-tasks',
        expect.objectContaining({ method: 'POST' }),
      );
      expect(pack).toHaveBeenCalledWith(expect.objectContaining({ taskId: 'task_created' }));
      expect(result.taskId).toBe('task_created');
      expect(result.autoApproved).toBe(false);
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('rejects propose-without-task when title and prompt are empty', async () => {
    const service = new ImplementationService(
      { db: {} } as never,
      { pack: jest.fn() } as never,
      { create: jest.fn() } as never,
      { get: jest.fn() } as never,
      { decrypt: jest.fn() } as never,
    );

    await expect(
      service.createProposal({
        organizationId: 'org_1',
        userId: 'user_1',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('ImplementationService.createProposal for follow-ups', () => {
  it('keeps the original agent, repo, and branch and adds the instructions', async () => {
    const create = jest.fn().mockResolvedValue({ id: 'prop_3', status: 'pending' });
    const pack = jest.fn().mockResolvedValue({
      task: { id: 'task_1', externalUrl: null, meetingId: null },
      repoFullName: 'acme/web',
      baseBranch: 'cursor/logout',
      preferredProvider: 'cursor',
      prompt: 'Implement logout',
    });
    const followUpSelect = {
      from: jest.fn().mockReturnValue({
        where: jest.fn().mockReturnValue({
          orderBy: jest.fn().mockReturnValue({
            limit: jest.fn().mockResolvedValue([
              {
                id: 'run_1',
                repoFullName: 'acme/web',
                branch: 'cursor/logout',
                provider: 'cursor',
                prUrl: 'https://github.com/acme/web/pull/4',
                externalRunId: 'bc-1',
                agentUrl: 'https://cursor.com/agents/bc-1',
              },
            ]),
          }),
        }),
      }),
    };
    const expandSelect = {
      from: jest.fn().mockReturnValue({
        where: jest.fn().mockReturnValue({
          limit: jest.fn().mockResolvedValue([{ id: 'task_1', externalId: null, externalKey: null }]),
        }),
      }),
    };
    const service = new ImplementationService(
      {
        db: {
          select: jest.fn().mockReturnValueOnce(expandSelect).mockReturnValueOnce(followUpSelect),
        },
      } as never,
      { pack } as never,
      { create } as never,
      { get: jest.fn() } as never,
      { decrypt: jest.fn() } as never,
    );
    const supersede = jest
      .spyOn(service, 'supersedePendingProposals')
      .mockResolvedValue(undefined);

    await service.createProposal({
      taskId: 'task_1',
      followUp: true,
      provider: 'tembo',
      repo: 'acme/other',
      branch: 'main',
      prompt: 'Also clear the session cookie.',
      organizationId: 'org_1',
      userId: 'user_1',
    });

    // Tembo can't resume a Cursor session, and another repo isn't the same PR.
    expect(pack).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'cursor', repo: 'acme/web', branch: 'cursor/logout' }),
    );
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          provider: 'cursor',
          sessionAgentId: 'bc-1',
          prompt: 'Implement logout\n\n## What to change\nAlso clear the session cookie.',
        }),
      }),
    );
    // The new request replaces any pending one the user never approved.
    expect(supersede).toHaveBeenCalledWith('org_1', 'task_1', 'user_1');
  });
});

describe('ImplementationService.cancelRun', () => {
  const running = {
    id: 'run_1',
    organizationId: 'org_1',
    taskId: 'task_1',
    proposalId: 'prop_1',
    provider: 'cursor' as const,
    status: 'running' as const,
    repoFullName: 'acme/web',
    branch: 'cursor/logout',
    prUrl: null,
    externalRunId: 'bc-1',
    agentUrl: 'https://cursor.com/agents/bc-1',
    error: null,
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
    promptSnapshot: 'Implement logout',
  };

  it('cancels the vendor session and returns the cancelled run', async () => {
    const cancel = jest.fn().mockResolvedValue(true);
    const decrypt = jest.fn().mockReturnValue('api-key');
    const service = new ImplementationService(
      {
        db: {
          select: jest
            .fn()
            .mockReturnValueOnce({
              from: jest.fn().mockReturnValue({
                where: jest.fn().mockReturnValue({
                  limit: jest.fn().mockResolvedValue([running]),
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
          update: jest.fn().mockReturnValue({
            set: jest.fn().mockReturnValue({
              where: jest.fn().mockReturnValue({
                returning: jest.fn().mockResolvedValue([{ ...running, status: 'cancelled' }]),
              }),
            }),
          }),
        },
      } as never,
      { pack: jest.fn() } as never,
      { create: jest.fn() } as never,
      { get: () => ({ cancel }) } as never,
      { decrypt } as never,
    );

    await expect(
      service.cancelRun({ organizationId: 'org_1', userId: 'user_1', runId: 'run_1' }),
    ).resolves.toEqual(
      expect.objectContaining({
        id: 'run_1',
        status: 'cancelled',
        agentUrl: 'https://cursor.com/agents/bc-1',
      }),
    );
    expect(cancel).toHaveBeenCalledWith('api-key', 'bc-1');
  });

  it('does not mark the run cancelled when the vendor has no active run', async () => {
    const update = jest.fn();
    const service = new ImplementationService(
      {
        db: {
          select: jest
            .fn()
            .mockReturnValueOnce({
              from: jest.fn().mockReturnValue({
                where: jest.fn().mockReturnValue({
                  limit: jest.fn().mockResolvedValue([running]),
                }),
              }),
            })
            .mockReturnValueOnce({
              from: jest.fn().mockReturnValue({
                where: jest.fn().mockReturnValue({
                  orderBy: jest.fn().mockReturnValue({
                    limit: jest.fn().mockResolvedValue([{ encryptedApiKey: 'encrypted' }]),
                  }),
                }),
              }),
            }),
          update,
        },
      } as never,
      { pack: jest.fn() } as never,
      { create: jest.fn() } as never,
      { get: () => ({ cancel: jest.fn().mockResolvedValue(false) }) } as never,
      { decrypt: jest.fn().mockReturnValue('api-key') } as never,
    );

    await expect(
      service.cancelRun({ organizationId: 'org_1', userId: 'user_1', runId: 'run_1' }),
    ).rejects.toThrow('had already finished this run');
    expect(update).not.toHaveBeenCalled();
  });

  it('rejects cancel when the run is already terminal or has no vendor id', async () => {
    const service = new ImplementationService(
      {
        db: {
          select: jest.fn().mockReturnValue({
            from: jest.fn().mockReturnValue({
              where: jest.fn().mockReturnValue({
                limit: jest.fn().mockResolvedValue([{ ...running, status: 'pr_ready' }]),
              }),
            }),
          }),
        },
      } as never,
      { pack: jest.fn() } as never,
      { create: jest.fn() } as never,
      { get: jest.fn() } as never,
      { decrypt: jest.fn() } as never,
    );

    await expect(
      service.cancelRun({ organizationId: 'org_1', userId: 'user_1', runId: 'run_1' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});

