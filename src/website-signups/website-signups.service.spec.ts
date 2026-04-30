import type { DrizzleService } from '@/database/drizzle.service';
import { WebsiteSignupsService } from './website-signups.service';

describe('WebsiteSignupsService', () => {
  let service: WebsiteSignupsService;
  let drizzle: {
    db: {
      insert: jest.Mock;
      update: jest.Mock;
    };
  };
  let insertReturning: jest.Mock;
  let updateWhere: jest.Mock;
  let updateSet: jest.Mock;

  beforeEach(() => {
    insertReturning = jest.fn();
    updateWhere = jest.fn();
    updateSet = jest.fn(() => ({
      where: updateWhere,
    }));

    drizzle = {
      db: {
        insert: jest.fn(() => ({
          values: jest.fn(() => ({
            onConflictDoNothing: jest.fn(() => ({
              returning: insertReturning,
            })),
          })),
        })),
        update: jest.fn(() => ({
          set: updateSet,
        })),
      },
    };

    service = new WebsiteSignupsService(drizzle as unknown as DrizzleService);
  });

  it('returns created without touching the database when honeypot is filled', async () => {
    const status = await service.createSignup({
      email: 'user@example.com',
      source: 'hero',
      detectedPlatform: 'mac',
      requestedPlatform: 'mac',
      website: 'bot-value',
    });

    expect(status).toBe('created');
    expect(drizzle.db.insert).not.toHaveBeenCalled();
    expect(drizzle.db.update).not.toHaveBeenCalled();
  });

  it('creates a website signup record for a new email', async () => {
    insertReturning.mockResolvedValue([{ id: 'ws_123' }]);

    const status = await service.createSignup({
      email: 'User@Example.com',
      source: 'cta',
      detectedPlatform: 'linux',
      requestedPlatform: 'mac',
      pageUrl: 'https://collabute.ai/',
      referrer: 'https://example.com/',
      website: '',
    });

    expect(status).toBe('created');
    expect(drizzle.db.insert).toHaveBeenCalledTimes(1);

    const insertValues = drizzle.db.insert.mock.results[0]?.value.values.mock.calls[0]?.[0];
    expect(insertValues).toEqual(
      expect.objectContaining({
        email: 'user@example.com',
        source: 'cta',
        detectedPlatform: 'linux',
        requestedPlatform: 'mac',
        pageUrl: 'https://collabute.ai/',
        referrer: 'https://example.com/',
      }),
    );
    expect(drizzle.db.update).not.toHaveBeenCalled();
  });

  it('updates metadata and returns updated for duplicate emails', async () => {
    insertReturning.mockResolvedValue([]);
    updateWhere.mockResolvedValue([{ id: 'ws_123' }]);

    const status = await service.createSignup({
      email: 'existing@example.com',
      source: 'pricing-annual',
      detectedPlatform: 'windows',
      requestedPlatform: 'windows',
      pageUrl: 'https://collabute.ai/pricing',
      website: '',
    });

    expect(status).toBe('updated');
    expect(drizzle.db.insert).toHaveBeenCalledTimes(1);
    expect(drizzle.db.update).toHaveBeenCalledTimes(1);
    expect(updateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'pricing-annual',
        detectedPlatform: 'windows',
        requestedPlatform: 'windows',
        pageUrl: 'https://collabute.ai/pricing',
        updatedAt: expect.any(Date),
      }),
    );
    expect(updateWhere).toHaveBeenCalledTimes(1);
  });
});
