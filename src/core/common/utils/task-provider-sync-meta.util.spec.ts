import { getTaskProviderSyncMeta } from './task-provider-sync-meta.util';

describe('getTaskProviderSyncMeta', () => {
  it('returns sync metadata from task_provider_connections', async () => {
    const lastSync = new Date('2026-05-29T10:00:00.000Z');
    const drizzle = {
      db: {
        select: jest.fn().mockReturnValue({
          from: jest.fn().mockReturnValue({
            where: jest.fn().mockReturnValue({
              limit: jest.fn().mockResolvedValue([
                {
                  lastSyncSucceededAt: lastSync,
                  lastSyncError: 'Token expired',
                },
              ]),
            }),
          }),
        }),
      },
    };

    await expect(
      getTaskProviderSyncMeta(drizzle as never, 'org_1', 'LINEAR'),
    ).resolves.toEqual({
      lastSyncedAt: '2026-05-29T10:00:00.000Z',
      lastSyncError: 'Token expired',
    });
  });

  it('returns null metadata when no connection exists', async () => {
    const drizzle = {
      db: {
        select: jest.fn().mockReturnValue({
          from: jest.fn().mockReturnValue({
            where: jest.fn().mockReturnValue({
              limit: jest.fn().mockResolvedValue([]),
            }),
          }),
        }),
      },
    };

    await expect(
      getTaskProviderSyncMeta(drizzle as never, 'org_1', 'JIRA'),
    ).resolves.toEqual({
      lastSyncedAt: null,
      lastSyncError: null,
    });
  });
});
