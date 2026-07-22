import { MorningBriefingService } from './services/morning-briefing.service';
import { ProactiveDeckService } from './services/proactive-deck.service';
import { buildCalendarProactiveCandidate } from './utils/calendar-briefing.util';

describe('briefing pipeline', () => {
  const graphDb = {
    isAvailable: jest.fn().mockReturnValue(true),
    runQuery: jest.fn().mockResolvedValue({ records: [] }),
  };
  const decisions = { listDecisions: jest.fn().mockResolvedValue([]) };
  const topics = { getTopicClusters: jest.fn().mockResolvedValue([]) };
  const ai = {
    isAvailable: jest.fn().mockReturnValue(false),
    generateStructuredOutput: jest.fn(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('feeds daily briefing actions into proactive deck candidates', async () => {
    const briefingAction = {
      id: 'task:task_1',
      title: 'Review ENG-99',
      reason: 'High priority task is overdue',
      priority: 'high' as const,
      actionType: 'prioritize_task' as const,
      cta: { label: 'Open task', targetType: 'task' as const, targetId: 'task_1' },
      sources: [{ type: 'task' as const, id: 'task_1', title: 'ENG-99' }],
      confidence: 0.78,
    };

    const limit = jest.fn().mockResolvedValue([]);
    const orderBy = jest.fn().mockReturnValue({ limit });
    const where = jest.fn().mockReturnValue({ orderBy, limit });
    const from = jest.fn().mockReturnValue({ where });
    const select = jest.fn().mockReturnValue({ from });

    const briefingInsert = jest.fn().mockReturnValue({
      values: jest.fn().mockReturnValue({
        onConflictDoUpdate: jest.fn().mockReturnValue({
          returning: jest.fn().mockResolvedValue([
            {
              id: 'brief_1',
              profile: 'pm',
              localDate: '2026-05-29',
              timezone: 'UTC',
              generatedAt: new Date(),
              expiresAt: new Date(Date.now() + 86400000),
              actions: [briefingAction],
              activeBlockerCount: 0,
              pendingDecision: null,
            },
          ]),
        }),
      }),
    });

    const morningBriefing = new MorningBriefingService(
      {
        db: {
          select,
          execute: jest.fn().mockResolvedValue({ rows: [] }),
          insert: briefingInsert,
        },
      } as never,
      graphDb as never,
      decisions as never,
      topics as never,
      ai as never,
    );

    const dailyBriefing = await morningBriefing.getDailyBriefing({
      userId: 'user_1',
      organizationId: 'org_1',
      profile: 'pm',
      timezone: 'UTC',
    });

    const calendarCandidate = buildCalendarProactiveCandidate(
      {
        id: 'evt_1',
        title: 'Planning',
        startTime: new Date(Date.now() + 3600000),
        endTime: new Date(Date.now() + 7200000),
        attendees: ['dev@acme.com'],
        attendeeProfiles: [{ email: 'dev@acme.com', displayName: 'Dev Lead', avatarUrl: null }],
      },
      { timezone: 'UTC', index: 0 },
    );

    expect(dailyBriefing.actions).toHaveLength(1);
    expect(dailyBriefing.actions[0]?.id).toBe('task:task_1');
    expect(calendarCandidate.richContent.calendar.attendees[0]?.displayName).toBe('Dev Lead');

    const deckMorningBriefing = {
      getDailyBriefing: jest.fn().mockResolvedValue({
        ...dailyBriefing,
        actions: [briefingAction],
      }),
      getActiveBlockersForOrganization: jest.fn().mockResolvedValue([]),
    };

    const deckLimit = jest.fn().mockResolvedValue([]);
    const deckOrderBy = jest.fn().mockReturnValue({ limit: deckLimit });
    const emptyWhereResult = Object.assign(Promise.resolve([]), {
      orderBy: deckOrderBy,
      limit: deckLimit,
    });
    const deckWhere = jest.fn().mockReturnValue(emptyWhereResult);
    const deckFrom = jest.fn().mockReturnValue({ where: deckWhere });
    const deckSelect = jest.fn().mockReturnValue({ from: deckFrom });
    const deckExecute = jest.fn().mockResolvedValue({ rows: [] });
    const deckInsert = jest.fn().mockReturnValue({
      values: jest.fn().mockImplementation((values: Record<string, unknown>) => ({
        onConflictDoUpdate: jest.fn().mockReturnValue({
          returning: jest.fn().mockResolvedValue([
            {
              id: 'deck_1',
              ...values,
            },
          ]),
        }),
      })),
    });

    const proactiveDeck = new ProactiveDeckService(
      { db: { select: deckSelect, execute: deckExecute, insert: deckInsert } } as never,
      deckMorningBriefing as never,
      ai as never,
      { get: jest.fn() } as never,
    );

    jest
      .spyOn(
        proactiveDeck as unknown as { buildSourceHash: () => Promise<string> },
        'buildSourceHash',
      )
      .mockResolvedValue('pipeline_hash');

    const deck = await proactiveDeck.getProactiveDeck({
      userId: 'user_1',
      organizationId: 'org_1',
      profile: 'pm',
      timezone: 'UTC',
    });

    expect(deckMorningBriefing.getDailyBriefing).toHaveBeenCalled();
    expect([deck.featuredCard, ...deck.cards].map((card) => card?.id)).toContain(
      'briefing:task:task_1',
    );
  });
});
