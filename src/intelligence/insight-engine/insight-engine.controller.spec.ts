import type { RequestUser } from '@/identity/session/types';
import { InsightEngineController } from './insight-engine.controller';

describe('InsightEngineController', () => {
  const analyticsMock = {
    isEnabled: jest.fn().mockReturnValue(true),
    capture: jest.fn(),
  };

  const buildUser = (id: string): RequestUser =>
    ({
      id,
      activeOrganizationId: 'org_123',
    }) as RequestUser;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('returns a proactive deck for supported briefing profiles', async () => {
    const proactiveDeck = {
      getProactiveDeck: jest.fn().mockResolvedValue({
        id: 'deck_1',
        profile: 'cto',
        profileLabel: 'CTO',
        localDate: '2026-05-24',
        timezone: 'Asia/Dubai',
        slot: 'morning',
        generatedAt: new Date().toISOString(),
        freshness: 'generated',
        featuredCard: null,
        cards: [],
      }),
    };
    const morningBriefing = {
      getMorningBriefing: jest.fn(),
      updateUserTimezone: jest.fn(),
    };
    const controller = new InsightEngineController(
      { listDecisions: jest.fn(), getTimeline: jest.fn() } as never,
      { getTopicClusters: jest.fn() } as never,
      morningBriefing as never,
      proactiveDeck as never,
      analyticsMock as never,
    );

    const response = { status: jest.fn() };
    const result = await controller.getProactiveDeck(
      {
        ...buildUser('user_1'),
        jobTitle: 'CTO',
      },
      'Asia/Dubai',
      undefined,
      undefined,
      response as never,
    );

    expect(response.status).not.toHaveBeenCalled();
    expect(morningBriefing.updateUserTimezone).toHaveBeenCalledWith({
      userId: 'user_1',
      timezone: 'Asia/Dubai',
    });
    expect(proactiveDeck.getProactiveDeck).toHaveBeenCalledWith({
      userId: 'user_1',
      organizationId: 'org_123',
      profile: 'cto',
      timezone: 'Asia/Dubai',
      uiLayout: undefined,
      refreshReason: null,
    });
    expect(result).toEqual(expect.objectContaining({ id: 'deck_1' }));
  });

  it('returns no content for proactive deck users without a supported profile', async () => {
    const proactiveDeck = {
      getProactiveDeck: jest.fn(),
    };
    const controller = new InsightEngineController(
      { listDecisions: jest.fn(), getTimeline: jest.fn() } as never,
      { getTopicClusters: jest.fn() } as never,
      { getMorningBriefing: jest.fn(), updateUserTimezone: jest.fn() } as never,
      proactiveDeck as never,
      analyticsMock as never,
    );

    const response = { status: jest.fn() };
    const result = await controller.getProactiveDeck(
      {
        ...buildUser('user_1'),
        jobTitle: 'Accountant',
      },
      'Asia/Dubai',
      undefined,
      undefined,
      response as never,
    );

    expect(result).toBeUndefined();
    expect(response.status).toHaveBeenCalledWith(204);
    expect(proactiveDeck.getProactiveDeck).not.toHaveBeenCalled();
  });
});
