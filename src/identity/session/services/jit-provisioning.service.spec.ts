import { JITProvisioningService } from './jit-provisioning.service';

function selectLimit(result: unknown[]) {
  return {
    from: jest.fn().mockReturnValue({
      where: jest.fn().mockReturnValue({
        limit: jest.fn().mockResolvedValue(result),
      }),
    }),
  };
}

describe('JITProvisioningService profile synchronization', () => {
  it('refreshes the WorkOS image for an existing local user', async () => {
    const updateWhere = jest.fn().mockResolvedValue(undefined);
    const updateSet = jest.fn().mockReturnValue({ where: updateWhere });
    const drizzle = {
      db: {
        select: jest.fn().mockReturnValue(
          selectLimit([
            {
              id: 'user-1',
              image: 'https://workoscdn.com/images/v1/stale',
            },
          ]),
        ),
        update: jest.fn().mockReturnValue({
          set: updateSet,
        }),
      },
    };
    const service = new JITProvisioningService(
      { get: jest.fn().mockReturnValue('workos-api-key') } as never,
      drizzle as never,
      { syncUser: jest.fn() } as never,
    );

    await service.provisionUser(
      'user-1',
      'behrooz@collabute.com',
      'Behrooz Evans',
      'https://workoscdn.com/images/v1/current',
    );

    expect(drizzle.db.update).toHaveBeenCalledTimes(1);
    expect(updateSet).toHaveBeenCalledWith({
      image: 'https://workoscdn.com/images/v1/current',
    });
    expect(updateWhere).toHaveBeenCalledTimes(1);
  });

  it('preserves an existing image when a partial session has no image claim', async () => {
    const drizzle = {
      db: {
        select: jest.fn().mockReturnValue(
          selectLimit([
            {
              id: 'user-1',
              image: 'https://workoscdn.com/images/v1/current',
            },
          ]),
        ),
        update: jest.fn(),
      },
    };
    const service = new JITProvisioningService(
      { get: jest.fn().mockReturnValue('workos-api-key') } as never,
      drizzle as never,
      { syncUser: jest.fn() } as never,
    );

    await service.provisionUser('user-1', 'behrooz@collabute.com', 'Behrooz Evans', null);

    expect(drizzle.db.update).not.toHaveBeenCalled();
  });

  it('marks pending invitations accepted when the user joins an organization', async () => {
    const updateWhere = jest.fn().mockResolvedValue(undefined);
    const updateSet = jest.fn().mockReturnValue({ where: updateWhere });
    const existingMembership = {
      id: 'mem-1',
      userId: 'user-1',
      organizationId: 'org-1',
      role: 'member',
      createdAt: new Date(),
    };
    const drizzle = {
      db: {
        select: jest
          .fn()
          .mockReturnValueOnce(selectLimit([{ id: 'user-1', image: null }]))
          .mockReturnValueOnce(selectLimit([{ id: 'org-1' }]))
          .mockReturnValueOnce(selectLimit([existingMembership])),
        update: jest.fn().mockReturnValue({ set: updateSet }),
      },
    };
    const service = new JITProvisioningService(
      { get: jest.fn().mockReturnValue('workos-api-key') } as never,
      drizzle as never,
      { syncUser: jest.fn() } as never,
    );

    await service.provisionUser('user-1', 'zara@example.com', 'Zara', null, 'org-1');

    expect(updateSet).toHaveBeenCalledWith({ status: 'accepted' });
    expect(updateWhere).toHaveBeenCalledTimes(1);
  });
});
