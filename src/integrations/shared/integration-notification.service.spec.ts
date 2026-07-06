import { IntegrationNotificationService } from './integration-notification.service';

jest.mock('@/identity/organization/resolve-user-organization', () => ({
  resolveUserOrganizationId: jest.fn(),
}));

import { resolveUserOrganizationId } from '@/identity/organization/resolve-user-organization';

describe('IntegrationNotificationService', () => {
  const drizzleMock = { db: {} };

  function flushMicrotasks(): Promise<void> {
    return new Promise((resolve) => setImmediate(resolve));
  }

  it('creates an INTEGRATION_CONNECTED notification when the organization resolves', async () => {
    (resolveUserOrganizationId as jest.Mock).mockResolvedValue('org_1');
    const inboxMock = { create: jest.fn().mockResolvedValue({ notification: {} }) };
    const service = new IntegrationNotificationService(drizzleMock as never, inboxMock as never);

    service.notifyConnected('user_1', 'google');
    await flushMicrotasks();

    expect(inboxMock.create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user_1',
        organizationId: 'org_1',
        type: 'INTEGRATION_CONNECTED',
        category: 'INTEGRATIONS',
        title: 'Google Calendar connected',
        metadata: { integration: 'google' },
      }),
    );
  });

  it('creates an INTEGRATION_DISCONNECTED notification when the organization resolves', async () => {
    (resolveUserOrganizationId as jest.Mock).mockResolvedValue('org_1');
    const inboxMock = { create: jest.fn().mockResolvedValue({ notification: {} }) };
    const service = new IntegrationNotificationService(drizzleMock as never, inboxMock as never);

    service.notifyDisconnected('user_1', 'notion');
    await flushMicrotasks();

    expect(inboxMock.create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user_1',
        organizationId: 'org_1',
        type: 'INTEGRATION_DISCONNECTED',
        category: 'INTEGRATIONS',
        title: 'Notion disconnected',
        metadata: { integration: 'notion' },
      }),
    );
  });

  it('does not call inbox.create when the organization cannot be resolved', async () => {
    (resolveUserOrganizationId as jest.Mock).mockResolvedValue(null);
    const inboxMock = { create: jest.fn() };
    const service = new IntegrationNotificationService(drizzleMock as never, inboxMock as never);

    service.notifyConnected('user_1', 'microsoft');
    await flushMicrotasks();

    expect(inboxMock.create).not.toHaveBeenCalled();
  });

  it('never throws when inbox.create rejects', async () => {
    (resolveUserOrganizationId as jest.Mock).mockResolvedValue('org_1');
    const inboxMock = { create: jest.fn().mockRejectedValue(new Error('db down')) };
    const service = new IntegrationNotificationService(drizzleMock as never, inboxMock as never);

    expect(() => service.notifyConnected('user_1', 'google')).not.toThrow();
    await flushMicrotasks();
  });
});
