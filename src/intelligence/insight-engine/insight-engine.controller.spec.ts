import { GATEWAY_ANALYTICS_EVENTS } from '@/intelligence/analytics/collabute-analytics';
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

  const createRedisMock = () => {
    const store = new Map<string, string>();

    return {
      isAvailable: jest.fn().mockReturnValue(true),
      get: jest.fn(async (key: string) => store.get(key) ?? null),
      set: jest.fn(async (key: string, value: string) => {
        store.set(key, value);
      }),
    };
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('dedupes personal digest pattern events across repeated reads', async () => {
    const digestGenerator = {
      generatePersonalDigest: jest.fn().mockResolvedValue({
        meetings: { total: 9 },
        decisions: { orphaned: 2 },
      }),
    };
    const redisMock = createRedisMock();
    const controller = new InsightEngineController(
      { listDecisions: jest.fn(), getTimeline: jest.fn() } as never,
      { getTopicClusters: jest.fn() } as never,
      digestGenerator as never,
      { getTeamInsights: jest.fn() } as never,
      {
        getMemoryDashboard: jest.fn(),
        getOrgMemoryProfile: jest.fn(),
        getMemoryHealth: jest.fn(),
        getFeedbackStats: jest.fn(),
        getPreferenceDrift: jest.fn(),
      } as never,
      { getMorningBriefing: jest.fn() } as never,
      { getProactiveDeck: jest.fn() } as never,
      { prepare: jest.fn(), createSlackDraft: jest.fn() } as never,
      redisMock as never,
      analyticsMock as never,
    );

    await controller.getPersonalDigest(buildUser('user_1'), '7');
    await controller.getPersonalDigest(buildUser('user_1'), '7');

    const patternEvents = analyticsMock.capture.mock.calls
      .map(([payload]) => payload.event)
      .filter((event) =>
        [
          GATEWAY_ANALYTICS_EVENTS.PATTERN_DETECTED_MEETING_OVERLOAD,
          GATEWAY_ANALYTICS_EVENTS.PATTERN_DETECTED_BLOCKER,
        ].includes(event),
      );

    expect(patternEvents).toEqual([
      GATEWAY_ANALYTICS_EVENTS.PATTERN_DETECTED_MEETING_OVERLOAD,
      GATEWAY_ANALYTICS_EVENTS.PATTERN_DETECTED_BLOCKER,
    ]);
    expect(
      analyticsMock.capture.mock.calls.filter(
        ([payload]) => payload.event === GATEWAY_ANALYTICS_EVENTS.INSIGHT_DISPLAYED,
      ),
    ).toHaveLength(2);
  });

  it('dedupes team pattern events across repeated org reads', async () => {
    const teamInsights = {
      getTeamInsights: jest.fn().mockResolvedValue({
        meetingEfficiency: {
          totalMeetings: 13,
          decisionsPerMeeting: 0.84,
        },
        followThroughRate: 0.82,
        orphanedDecisions: [],
      }),
    };
    const redisMock = createRedisMock();
    const controller = new InsightEngineController(
      { listDecisions: jest.fn(), getTimeline: jest.fn() } as never,
      { getTopicClusters: jest.fn() } as never,
      { generatePersonalDigest: jest.fn() } as never,
      teamInsights as never,
      {
        getMemoryDashboard: jest.fn(),
        getOrgMemoryProfile: jest.fn(),
        getMemoryHealth: jest.fn(),
        getFeedbackStats: jest.fn(),
        getPreferenceDrift: jest.fn(),
      } as never,
      { getMorningBriefing: jest.fn() } as never,
      { getProactiveDeck: jest.fn() } as never,
      { prepare: jest.fn(), createSlackDraft: jest.fn() } as never,
      redisMock as never,
      analyticsMock as never,
    );

    await controller.getTeamInsights(buildUser('user_1'), '7');
    await controller.getTeamInsights(buildUser('user_2'), '7');

    const patternEvents = analyticsMock.capture.mock.calls
      .map(([payload]) => payload.event)
      .filter((event) => event === GATEWAY_ANALYTICS_EVENTS.PATTERN_DETECTED_HIGH_EFFICIENCY);

    expect(patternEvents).toHaveLength(1);
    expect(
      analyticsMock.capture.mock.calls.filter(
        ([payload]) => payload.event === GATEWAY_ANALYTICS_EVENTS.INSIGHT_DISPLAYED,
      ),
    ).toHaveLength(2);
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
    const redisMock = createRedisMock();
    const controller = new InsightEngineController(
      { listDecisions: jest.fn(), getTimeline: jest.fn() } as never,
      { getTopicClusters: jest.fn() } as never,
      { generatePersonalDigest: jest.fn() } as never,
      { getTeamInsights: jest.fn() } as never,
      {
        getMemoryDashboard: jest.fn(),
        getOrgMemoryProfile: jest.fn(),
        getMemoryHealth: jest.fn(),
        getFeedbackStats: jest.fn(),
        getPreferenceDrift: jest.fn(),
      } as never,
      morningBriefing as never,
      proactiveDeck as never,
      { prepare: jest.fn(), createSlackDraft: jest.fn() } as never,
      redisMock as never,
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
    const redisMock = createRedisMock();
    const controller = new InsightEngineController(
      { listDecisions: jest.fn(), getTimeline: jest.fn() } as never,
      { getTopicClusters: jest.fn() } as never,
      { generatePersonalDigest: jest.fn() } as never,
      { getTeamInsights: jest.fn() } as never,
      {
        getMemoryDashboard: jest.fn(),
        getOrgMemoryProfile: jest.fn(),
        getMemoryHealth: jest.fn(),
        getFeedbackStats: jest.fn(),
        getPreferenceDrift: jest.fn(),
      } as never,
      { getMorningBriefing: jest.fn(), updateUserTimezone: jest.fn() } as never,
      proactiveDeck as never,
      { prepare: jest.fn(), createSlackDraft: jest.fn() } as never,
      redisMock as never,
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
