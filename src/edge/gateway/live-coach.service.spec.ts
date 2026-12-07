import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { RequestUser } from '@/identity/session/types';
import { LiveCoachService } from './live-coach.service';

describe('LiveCoachService', () => {
  const selectLimit = jest.fn();
  const fetchMock = jest.fn();
  const config = { get: jest.fn() };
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
    config.get.mockReturnValue(undefined);
    selectLimit.mockResolvedValue([{ id: 'm1' }]);
    global.fetch = fetchMock as unknown as typeof fetch;
    service = new LiveCoachService(drizzle as never, config as never);
  });

  const gatewayAnswer = (probability: number) =>
    ({
      ok: true,
      json: async () => ({
        answers: { needsReply: { type: 'boolean', probability } },
      }),
    }) as Response;

  it('falls back to the heuristic when the AI Gateway is not configured', async () => {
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
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('asks TypeSafe Jev through the Vercel AI Gateway when the key is set', async () => {
    config.get.mockReturnValue('gateway-key');
    fetchMock.mockResolvedValue(gatewayAnswer(0.81));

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
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://ai-gateway.vercel.sh/v1/evaluate');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer gateway-key');
    const body = JSON.parse(init.body as string);
    expect(body.model).toBe('typesafe-ai/jev');
    expect(body.state).toEqual({
      utterance: 'Walk me through the pricing change.',
    });
    expect(body.questions.needsReply.type).toBe('boolean');
  });

  it('does not offer when the reply probability is under the threshold', async () => {
    config.get.mockReturnValue('gateway-key');
    fetchMock.mockResolvedValue(gatewayAnswer(0.4));

    await expect(
      service.judge({
        meetingId: 'm1',
        utterance: 'Okay then.',
        user,
        organizationId: 'org-1',
      }),
    ).resolves.toEqual({ offer: false, noul: 0.4, source: 'typesafe' });
  });

  it('uses the heuristic when the gateway returns an error status', async () => {
    config.get.mockReturnValue('gateway-key');
    fetchMock.mockResolvedValue({ ok: false, status: 502 } as Response);

    await expect(
      service.judge({
        meetingId: 'm1',
        utterance: 'Can you send the deck?',
        user,
        organizationId: 'org-1',
      }),
    ).resolves.toEqual({ offer: true, noul: null, source: 'fallback' });
  });

  it('uses the heuristic when the gateway call throws', async () => {
    config.get.mockReturnValue('gateway-key');
    fetchMock.mockRejectedValue(new Error('timeout'));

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
