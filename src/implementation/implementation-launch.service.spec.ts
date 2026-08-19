import {
  ImplementationLaunchService,
  parseLaunchPayload,
} from './implementation-launch.service';

describe('ImplementationLaunchService.launchApprovedProposal', () => {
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
      { get: () => ({ launch }) } as never,
      { decrypt: jest.fn() } as never,
      { createToken: jest.fn() } as never,
      { resolveMcpUrl: jest.fn() } as never,
    );

    await expect(
      service.launchApprovedProposal({ proposalId: 'prop_1', organizationId: 'org_1' }),
    ).resolves.toEqual({ runId: '', skipped: true });
    expect(launch).not.toHaveBeenCalled();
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
      { get: () => ({ launch }) } as never,
      { decrypt: jest.fn() } as never,
      { createToken: jest.fn() } as never,
      { resolveMcpUrl: jest.fn() } as never,
    );

    await expect(
      service.launchApprovedProposal({ proposalId: 'prop_1', organizationId: 'org_1' }),
    ).resolves.toEqual({ runId: 'run_1', skipped: true });
    expect(launch).not.toHaveBeenCalled();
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
      { get: () => ({ launch }) } as never,
      { decrypt: jest.fn() } as never,
      { createToken: jest.fn() } as never,
      { resolveMcpUrl: jest.fn() } as never,
    );

    await expect(
      service.launchApprovedProposal({ proposalId: 'prop_1', organizationId: 'org_1' }),
    ).resolves.toEqual({ runId: 'run_1', skipped: true });
    expect(launch).not.toHaveBeenCalled();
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
});
