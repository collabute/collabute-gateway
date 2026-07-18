import { NotificationDigestService } from './notification-digest.service';

describe('NotificationDigestService — email digest', () => {
  it('sends a digest email after delivering the in-app digest notification', async () => {
    const items = [
      {
        id: 'q1',
        userId: 'user_1',
        organizationId: 'org_1',
        category: 'TICKET_UPDATE',
        type: 'TASK_UPDATED',
        title: 'Task A moved to Done',
        description: null,
        sourceType: null,
        sourceId: null,
        actionUrl: null,
        metadata: null,
        queuedAt: new Date(),
        deliveredAt: null,
      },
    ];

    const db = {
      select: jest.fn().mockReturnValue({ from: jest.fn().mockReturnValue({ where: jest.fn().mockResolvedValue(items) }) }),
      update: jest.fn().mockReturnValue({ set: jest.fn().mockReturnValue({ where: jest.fn().mockResolvedValue(undefined) }) }),
    };

    const inboxService = {
      createImmediateDigestNotification: jest.fn().mockResolvedValue({ id: 'notif_1' }),
    };

    const emailService = { sendDigestEmail: jest.fn().mockResolvedValue(undefined) };

    const service = new NotificationDigestService(
      { db } as never,
      inboxService as never,
      emailService as never,
    );

    await service.deliverHourlyDigests();

    expect(emailService.sendDigestEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user_1',
        organizationId: 'org_1',
        category: 'TICKET_UPDATE',
      }),
    );
  });
});
