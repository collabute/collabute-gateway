import { EarlyBirdService } from './early-bird.service';
import type { DrizzleService } from '@/database/drizzle.service';

describe('EarlyBirdService', () => {
  let service: EarlyBirdService;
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

    service = new EarlyBirdService(drizzle as unknown as DrizzleService);
  });

  it('returns subscribed without touching the database when honeypot is filled', async () => {
    const status = await service.createSignup({
      email: 'user@example.com',
      source: 'hero',
      detectedPlatform: 'windows',
      requestedPlatform: 'windows',
      website: 'bot-value',
    });

    expect(status).toBe('subscribed');
    expect(drizzle.db.insert).not.toHaveBeenCalled();
    expect(drizzle.db.update).not.toHaveBeenCalled();
  });

  it('creates a signup for a new email', async () => {
    insertReturning.mockResolvedValue([{ id: 'eb_123' }]);

    const status = await service.createSignup({
      email: 'User@Example.com',
      source: 'cta',
      detectedPlatform: 'linux',
      requestedPlatform: 'windows',
      website: '',
    });

    expect(status).toBe('subscribed');
    expect(drizzle.db.insert).toHaveBeenCalledTimes(1);

    const insertValues = drizzle.db.insert.mock.results[0]?.value.values.mock.calls[0]?.[0];
    expect(insertValues).toEqual(
      expect.objectContaining({
        email: 'user@example.com',
        source: 'cta',
        detectedPlatform: 'linux',
        requestedPlatform: 'windows',
      }),
    );
    expect(drizzle.db.update).not.toHaveBeenCalled();
  });

  it('updates signup metadata and returns already_joined for duplicate emails', async () => {
    insertReturning.mockResolvedValue([]);
    updateWhere.mockResolvedValue([{ id: 'eb_123' }]);

    const status = await service.createSignup({
      email: 'existing@example.com',
      source: 'pricing',
      detectedPlatform: 'android',
      requestedPlatform: 'windows',
      website: '',
    });

    expect(status).toBe('already_joined');
    expect(drizzle.db.insert).toHaveBeenCalledTimes(1);
    expect(drizzle.db.update).toHaveBeenCalledTimes(1);
    expect(updateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'pricing',
        detectedPlatform: 'android',
        requestedPlatform: 'windows',
        updatedAt: expect.any(Date),
      }),
    );
    expect(updateWhere).toHaveBeenCalledTimes(1);
  });
});
