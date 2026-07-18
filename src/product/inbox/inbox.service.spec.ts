import { InboxService } from './inbox.service';

describe('InboxService.create — email dispatch', () => {
  function makeInsertDb(
    returning: unknown[] = [
      {
        id: 'notif_1',
        title: 'Weekly sync',
        description: null,
        type: 'TRANSCRIPT_READY',
        category: 'MEETING_SUMMARY',
        sourceType: null,
        sourceId: null,
        actionUrl: null,
        read: false,
        createdAt: new Date(),
        metadata: null,
      },
    ],
  ) {
    return {
      insert: jest.fn().mockReturnValue({
        values: jest.fn().mockReturnValue({ returning: jest.fn().mockResolvedValue(returning) }),
      }),
    };
  }

  it('calls emailService.sendForNotification after an IMMEDIATE notification is created', async () => {
    const db = makeInsertDb();
    const sendForNotification = jest.fn().mockResolvedValue(undefined);

    const service = new InboxService(
      { db } as never,
      { getDeliveryMode: async () => 'IMMEDIATE' } as never,
      undefined,
      { sendForNotification } as never,
    );

    await service.create({
      userId: 'user_1',
      organizationId: 'org_1',
      type: 'TRANSCRIPT_READY',
      category: 'MEETING_SUMMARY',
      title: 'Weekly sync',
    });

    expect(sendForNotification).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user_1', type: 'TRANSCRIPT_READY' }),
      'notif_1',
    );
  });

  it('does not call emailService when delivery mode is OFF', async () => {
    const db = makeInsertDb();
    const sendForNotification = jest.fn();

    const service = new InboxService(
      { db } as never,
      { getDeliveryMode: async () => 'OFF' } as never,
      undefined,
      { sendForNotification } as never,
    );

    await service.create({
      userId: 'user_1',
      organizationId: 'org_1',
      type: 'TRANSCRIPT_READY',
      category: 'MEETING_SUMMARY',
      title: 'Weekly sync',
    });

    expect(sendForNotification).not.toHaveBeenCalled();
  });
});
