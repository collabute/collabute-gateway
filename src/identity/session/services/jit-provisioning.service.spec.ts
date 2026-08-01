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
});
