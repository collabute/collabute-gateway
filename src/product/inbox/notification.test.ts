import { InboxService } from './inbox.service';
import {
  isNotificationCategory,
  NotificationPreferencesService,
} from './notification-preferences.service';

function makeInsertDb(returningRows: unknown[] = []) {
  const inserted: unknown[] = [];
  const db = {
    insert: () => ({
      values: (value: unknown) => {
        inserted.push(value);
        return {
          returning: async () => returningRows,
        };
      },
    }),
  };

  return { db, inserted };
}

function makeNotificationRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'notification_1',
    userId: 'user_1',
    organizationId: 'org_1',
    type: 'TRANSCRIPT_READY',
    category: 'MEETING_SUMMARY',
    title: 'Transcript ready',
    description: 'Your meeting is ready',
    sourceType: 'MEETING',
    sourceId: 'meeting_1',
    actionUrl: '/meetings/meeting_1',
    metadata: null,
    read: false,
    createdAt: new Date('2026-05-20T00:00:00.000Z'),
    updatedAt: new Date('2026-05-20T00:00:00.000Z'),
    ...overrides,
  };
}

describe('notification preferences', () => {
  it('defaults every supported category to immediate', async () => {
    const service = new NotificationPreferencesService({
      db: {
        select: () => ({
          from: () => ({
            where: async () => [],
          }),
        }),
      },
    } as never);

    const result = await service.list('user_1');

    expect(result.preferences).toHaveLength(5);
    expect(result.preferences.map((preference) => preference.category)).toEqual([
      'MEETING_SUMMARY',
      'TICKET_UPDATE',
      'BLOCKER_ALERT',
      'INTEGRATIONS',
      'PRODUCT_TIPS',
    ]);
    expect(result.preferences.every((preference) => preference.deliveryMode === 'IMMEDIATE')).toBe(
      true,
    );
  });

  it('rejects duplicate updates for the same category', async () => {
    const service = new NotificationPreferencesService({ db: {} } as never);

    await expect(
      service.update('user_1', [
        { category: 'MEETING_SUMMARY', deliveryMode: 'IMMEDIATE' },
        { category: 'MEETING_SUMMARY', deliveryMode: 'OFF' },
      ]),
    ).rejects.toThrow('Duplicate notification category');
  });

  it('only accepts the MVP notification categories', () => {
    expect(isNotificationCategory('MEETING_SUMMARY')).toBe(true);
    expect(isNotificationCategory('TICKET_UPDATE')).toBe(true);
    expect(isNotificationCategory('BLOCKER_ALERT')).toBe(true);
    expect(isNotificationCategory('INTEGRATIONS')).toBe(true);
    expect(isNotificationCategory('PRODUCT_TIPS')).toBe(true);
    expect(isNotificationCategory('TEAM_QUESTION')).toBe(false);
  });
});

describe('InboxService notification delivery modes', () => {
  const input = {
    userId: 'user_1',
    organizationId: 'org_1',
    category: 'MEETING_SUMMARY' as const,
    type: 'TRANSCRIPT_READY' as const,
    title: 'Transcript ready',
    description: 'Your meeting is ready',
    sourceType: 'MEETING' as const,
    sourceId: 'meeting_1',
    actionUrl: '/meetings/meeting_1',
  };

  it('creates and returns immediate notifications', async () => {
    const { db, inserted } = makeInsertDb([makeNotificationRow()]);
    const service = new InboxService(
      { db } as never,
      { getDeliveryMode: async () => 'IMMEDIATE' } as never,
    );

    const result = await service.create(input);

    expect('notification' in result).toBe(true);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({ category: 'MEETING_SUMMARY' });
  });

  it('queues batched notifications without creating an inbox row', async () => {
    const { db, inserted } = makeInsertDb();
    const service = new InboxService(
      { db } as never,
      { getDeliveryMode: async () => 'BATCHED' } as never,
    );

    const result = await service.create(input);

    expect(result).toEqual({ queued: true, deliveryMode: 'BATCHED' });
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({ category: 'MEETING_SUMMARY' });
  });

  it('skips off notifications without inserting anything', async () => {
    const { db, inserted } = makeInsertDb();
    const service = new InboxService(
      { db } as never,
      { getDeliveryMode: async () => 'OFF' } as never,
    );

    const result = await service.create(input);

    expect(result).toEqual({ skipped: true, reason: 'delivery_mode_off' });
    expect(inserted).toHaveLength(0);
  });
});
