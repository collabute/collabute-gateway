import { WorkosWebhookService } from './workos-webhook.service';

describe('WorkosWebhookService user profile events', () => {
  it('synchronizes an updated WorkOS user into the local profile', async () => {
    const provisionUser = jest.fn().mockResolvedValue({ id: 'user-1' });
    const service = new WorkosWebhookService(
      {
        get: jest.fn((key: string) =>
          key === 'WORKOS_WEBHOOK_SECRET' ? 'webhook-secret' : 'workos-api-key',
        ),
      } as never,
      {} as never,
      { provisionUser } as never,
      { scheduleSeatQuantitySync: jest.fn() } as never,
      { revokeAllForMember: jest.fn() } as never,
    );
    (
      service as unknown as {
        workos: {
          userManagement: {
            getUser: jest.Mock;
          };
        };
      }
    ).workos = {
      userManagement: {
        getUser: jest.fn().mockResolvedValue({
          id: 'user-1',
          email: 'behrooz@collabute.com',
          firstName: 'Behrooz',
          lastName: 'Evans',
          profilePictureUrl: 'https://workoscdn.com/images/v1/current',
        }),
      },
    };

    await (
      service as unknown as {
        handleEvent: (event: {
          id: string;
          event: string;
          data: Record<string, unknown>;
        }) => Promise<void>;
      }
    ).handleEvent({
      id: 'event-1',
      event: 'user.updated',
      data: { id: 'user-1' },
    });

    expect(provisionUser).toHaveBeenCalledWith(
      'user-1',
      'behrooz@collabute.com',
      'Behrooz Evans',
      'https://workoscdn.com/images/v1/current',
    );
  });

  it('removes inactive memberships, revokes agent access and synchronizes seat quantity', async () => {
    const deleteWhere = jest.fn().mockResolvedValue(undefined);
    const scheduleSeatQuantitySync = jest.fn();
    const revokeAllForMember = jest.fn().mockResolvedValue(undefined);
    const service = new WorkosWebhookService(
      {
        get: jest.fn((key: string) =>
          key === 'WORKOS_WEBHOOK_SECRET' ? 'webhook-secret' : 'workos-api-key',
        ),
      } as never,
      {
        db: {
          delete: jest.fn(() => ({ where: deleteWhere })),
        },
      } as never,
      {} as never,
      { scheduleSeatQuantitySync } as never,
      { revokeAllForMember } as never,
    );

    await (
      service as unknown as {
        handleEvent: (event: {
          id: string;
          event: string;
          data: Record<string, unknown>;
        }) => Promise<void>;
      }
    ).handleEvent({
      id: 'event-2',
      event: 'organization_membership.deleted',
      data: {
        organization_id: 'org-1',
        user_id: 'user-1',
      },
    });

    expect(deleteWhere).toHaveBeenCalled();
    expect(revokeAllForMember).toHaveBeenCalledWith('user-1', 'org-1');
    expect(scheduleSeatQuantitySync).toHaveBeenCalledWith('org-1');
  });

  it('ignores pending memberships instead of deleting the member row', async () => {
    const deleteWhere = jest.fn().mockResolvedValue(undefined);
    const scheduleSeatQuantitySync = jest.fn();
    const getUser = jest.fn();
    const service = new WorkosWebhookService(
      {
        get: jest.fn((key: string) =>
          key === 'WORKOS_WEBHOOK_SECRET' ? 'webhook-secret' : 'workos-api-key',
        ),
      } as never,
      {
        db: {
          delete: jest.fn(() => ({ where: deleteWhere })),
        },
      } as never,
      {} as never,
      { scheduleSeatQuantitySync } as never,
      { revokeAllForMember: jest.fn() } as never,
    );
    (service as unknown as { workos: { userManagement: { getUser: jest.Mock } } }).workos = {
      userManagement: { getUser },
    };

    await (
      service as unknown as {
        handleEvent: (event: {
          id: string;
          event: string;
          data: Record<string, unknown>;
        }) => Promise<void>;
      }
    ).handleEvent({
      id: 'event-3',
      event: 'organization_membership.created',
      data: {
        organization_id: 'org-1',
        user_id: 'user-1',
        status: 'pending',
      },
    });

    expect(deleteWhere).not.toHaveBeenCalled();
    expect(getUser).not.toHaveBeenCalled();
    expect(scheduleSeatQuantitySync).not.toHaveBeenCalled();
  });
});
