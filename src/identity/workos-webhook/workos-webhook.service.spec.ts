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
});
