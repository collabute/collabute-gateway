import { AgentProposalsService } from './agent-proposals.service';

describe('AgentProposalsService.approve', () => {
  function makeService(updated: { id: string; actionType: string }) {
    const emitImplementationLaunchRequested = jest.fn().mockResolvedValue(undefined);
    const db = {
      select: jest.fn().mockReturnValue({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            limit: jest.fn().mockResolvedValue([{ id: updated.id, status: 'pending' }]),
          }),
        }),
      }),
      update: jest.fn().mockReturnValue({
        set: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            returning: jest.fn().mockResolvedValue([updated]),
          }),
        }),
      }),
    };

    const service = new AgentProposalsService(
      { db } as never,
      { emitImplementationLaunchRequested } as never,
    );

    return { service, emitImplementationLaunchRequested };
  }

  it('enqueues the implementation worker only for launch_implementation', async () => {
    const { service, emitImplementationLaunchRequested } = makeService({
      id: 'prop_1',
      actionType: 'launch_implementation',
    });

    await service.approve('prop_1', 'org_1', 'user_1');

    expect(emitImplementationLaunchRequested).toHaveBeenCalledWith({
      proposalId: 'prop_1',
      organizationId: 'org_1',
    });
  });

  it('does not enqueue for other proposal types', async () => {
    const { service, emitImplementationLaunchRequested } = makeService({
      id: 'prop_2',
      actionType: 'memory:note',
    });

    await service.approve('prop_2', 'org_1', 'user_1');

    expect(emitImplementationLaunchRequested).not.toHaveBeenCalled();
  });

  it('reverts approval when the implementation worker cannot be queued', async () => {
    const emitImplementationLaunchRequested = jest
      .fn()
      .mockRejectedValue(new Error('inngest down'));
    const set = jest.fn().mockReturnValue({
      where: jest.fn().mockReturnValue({
        returning: jest.fn().mockResolvedValue([
          { id: 'prop_1', actionType: 'launch_implementation' },
        ]),
      }),
    });
    const update = jest.fn().mockReturnValue({ set });
    const service = new AgentProposalsService(
      {
        db: {
          select: jest.fn().mockReturnValue({
            from: jest.fn().mockReturnValue({
              where: jest.fn().mockReturnValue({
                limit: jest.fn().mockResolvedValue([{ id: 'prop_1', status: 'pending' }]),
              }),
            }),
          }),
          update,
        },
      } as never,
      { emitImplementationLaunchRequested } as never,
    );

    await expect(service.approve('prop_1', 'org_1', 'user_1')).rejects.toThrow(
      'The implementation worker could not be queued',
    );
    expect(set).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'pending',
        approvedBy: null,
        approvedAt: null,
      }),
    );
  });
});
