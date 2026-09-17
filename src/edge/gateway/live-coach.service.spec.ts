import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { RequestUser } from '@/identity/session/types';
import { LiveCoachService } from './live-coach.service';

describe('LiveCoachService', () => {
  const selectLimit = jest.fn();
  const systemOne = jest.fn();
  const drizzle = {
    db: {
      select: jest.fn(() => ({
        from: jest.fn(() => ({
          where: jest.fn(() => ({
            limit: selectLimit,
          })),
        })),
      })),
    },
  };
  const user = { id: 'user-1' } as RequestUser;
  let service: LiveCoachService;

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.TYPESAFE_API_KEY;
    selectLimit.mockResolvedValue([{ id: 'm1' }]);
    service = new LiveCoachService(drizzle as never);
    service.createClient = () => ({ systemOne });
  });

  it('falls back to the heuristic when TypeSafe is not configured', async () => {
    await expect(
      service.judge({
        meetingId: 'm1',
        utterance: 'Can you send the deck?',
        user,
        organizationId: 'org-1',
      }),
    ).resolves.toEqual({
      offer: true,
      noul: null,
      source: 'fallback',
    });
    expect(systemOne).not.toHaveBeenCalled();
  });

  it('returns a TypeSafe noul when the key is set', async () => {
    process.env.TYPESAFE_API_KEY = 'key';
    systemOne.mockResolvedValue({ answers: { needsReply: { noul: 0.81 } } });

    await expect(
      service.judge({
        meetingId: 'm1',
        utterance: 'Walk me through the pricing change.',
        user,
        organizationId: 'org-1',
      }),
    ).resolves.toEqual({
      offer: true,
      noul: 0.81,
      source: 'typesafe',
    });
  });

  it('uses the heuristic when TypeSafe throws', async () => {
    process.env.TYPESAFE_API_KEY = 'key';
    systemOne.mockRejectedValue(new Error('timeout'));

    await expect(
      service.judge({
        meetingId: 'm1',
        utterance: 'Sounds good.',
        user,
        organizationId: 'org-1',
      }),
    ).resolves.toEqual({
      offer: false,
      noul: null,
      source: 'fallback',
    });
  });

  it('forbids a meeting the user cannot access', async () => {
    selectLimit.mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: 'm1' }]);

    await expect(
      service.judge({
        meetingId: 'm1',
        utterance: 'Can you send the deck?',
        user,
        organizationId: 'org-1',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('returns not found when the meeting is missing', async () => {
    selectLimit.mockResolvedValueOnce([]).mockResolvedValueOnce([]);

    await expect(
      service.judge({
        meetingId: 'missing',
        utterance: 'Can you send the deck?',
        user,
        organizationId: 'org-1',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
