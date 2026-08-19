import { InngestService } from './inngest.service';
import { inngest } from './inngest.client';

jest.mock('./inngest.client', () => ({
  inngest: {
    send: jest.fn().mockResolvedValue(undefined),
  },
}));

describe('InngestService external task sync', () => {
  const service = new InngestService();
  const sendMock = inngest.send as jest.Mock;

  beforeEach(() => {
    sendMock.mockClear();
  });

  it('emits full sync on OAuth connect by default', async () => {
    await service.emitExternalTaskSyncRequested({
      organizationId: 'org_1',
      providerType: 'LINEAR',
      fullSync: true,
    });

    expect(sendMock).toHaveBeenCalledWith({
      name: 'task-management/external-task-sync.requested',
      data: {
        organizationId: 'org_1',
        providerType: 'LINEAR',
        fullSync: true,
      },
    });
  });

  it('emits incremental sync when fullSync is false', async () => {
    await service.emitExternalTaskSyncRequested({
      organizationId: 'org_2',
      providerType: 'JIRA',
      fullSync: false,
    });

    expect(sendMock).toHaveBeenCalledWith({
      name: 'task-management/external-task-sync.requested',
      data: {
        organizationId: 'org_2',
        providerType: 'JIRA',
        fullSync: false,
      },
    });
  });

  it('emits implementation launch events after proposal approve', async () => {
    await service.emitImplementationLaunchRequested({
      proposalId: 'prop_1',
      organizationId: 'org_4',
    });

    expect(sendMock).toHaveBeenCalledWith({
      id: 'implementation-launch/prop_1',
      name: 'implementation/launch.requested',
      data: {
        proposalId: 'prop_1',
        organizationId: 'org_4',
      },
    });
  });

  it('emits webhook registration retry events', async () => {
    await service.emitWebhookRegistrationRetry({
      organizationId: 'org_3',
      providerType: 'LINEAR',
    });

    expect(sendMock).toHaveBeenCalledWith({
      name: 'webhook/registration-retry',
      data: {
        organizationId: 'org_3',
        providerType: 'LINEAR',
      },
    });
  });
});
