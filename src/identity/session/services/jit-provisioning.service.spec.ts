import { DeletedWorkosUserError, JITProvisioningService } from './jit-provisioning.service';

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
  const fetchMock = jest.spyOn(global, 'fetch');

  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(new Response('{}', { status: 200 }));
  });

  afterAll(() => fetchMock.mockRestore());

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
      { get: jest.fn() } as never,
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
      { get: jest.fn() } as never,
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
      { get: jest.fn() } as never,
    );

    await service.provisionUser('user-1', 'zara@example.com', 'Zara', null, 'org-1');

    expect(updateSet).toHaveBeenCalledWith({ status: 'accepted' });
    expect(updateWhere).toHaveBeenCalledTimes(1);
  });

  it('emails the signup inbox only when a new user row is created', async () => {
    const notifyNewRegistration = jest.fn().mockResolvedValue(undefined);
    const startFounderOutreach = jest.fn().mockResolvedValue(undefined);
    const drizzle = {
      db: {
        select: jest
          .fn()
          .mockReturnValueOnce(selectLimit([]))
          .mockReturnValueOnce(selectLimit([])),
        insert: jest.fn().mockReturnValue({
          values: jest.fn().mockResolvedValue(undefined),
        }),
      },
    };
    const config = {
      get: jest.fn((key: string) =>
        key === 'SIGNUP_NOTIFY_EMAIL' ? 'behrooz@collabute.com' : 'workos-api-key',
      ),
    };
    const service = new JITProvisioningService(
      config as never,
      drizzle as never,
      { syncUser: jest.fn().mockResolvedValue(undefined) } as never,
      { get: jest.fn().mockReturnValue({ notifyNewRegistration, startFounderOutreach }) } as never,
    );

    await service.provisionUser('user-new', 'ada@example.com', 'Ada Lovelace', null);

    expect(notifyNewRegistration).toHaveBeenCalledWith({
      userId: 'user-new',
      email: 'ada@example.com',
      name: 'Ada Lovelace',
      notifyEmail: 'behrooz@collabute.com',
    });
    expect(startFounderOutreach).toHaveBeenCalledWith('user-new');
  });

  it('refuses to recreate a user whose WorkOS account was deleted', async () => {
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 404 }));
    const insert = jest.fn();
    const drizzle = {
      db: {
        select: jest
          .fn()
          .mockReturnValueOnce(selectLimit([]))
          .mockReturnValueOnce(selectLimit([])),
        insert,
      },
    };
    const service = new JITProvisioningService(
      { get: jest.fn().mockReturnValue('workos-api-key') } as never,
      drizzle as never,
      { syncUser: jest.fn() } as never,
      { get: jest.fn() } as never,
    );

    await expect(
      service.provisionUser('user_deleted', 'gone@example.com', null, null, 'org_1'),
    ).rejects.toBeInstanceOf(DeletedWorkosUserError);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.workos.com/user_management/users/user_deleted',
      expect.anything(),
    );
    expect(insert).not.toHaveBeenCalled();
  });
});
