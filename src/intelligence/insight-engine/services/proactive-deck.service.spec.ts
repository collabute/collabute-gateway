import { createHmac } from 'node:crypto';
import { ProactiveDeckService } from './proactive-deck.service';
import type { DailyBriefingResponse, ProactiveDeckResponse } from '../insight-engine.types';

function createInsertReturningMock<T>(row: T) {
  const returning = jest.fn().mockResolvedValue([row]);
  const onConflictDoUpdate = jest.fn().mockReturnValue({ returning });
  const values = jest.fn().mockReturnValue({ onConflictDoUpdate });
  const insert = jest.fn().mockReturnValue({ values });
  return { insert, values, onConflictDoUpdate, returning };
}

function mockWhere(rows: unknown[] = []) {
  const limit = jest.fn().mockResolvedValue(rows);
  const orderBy = jest.fn().mockReturnValue({ limit });
  return Object.assign(Promise.resolve(rows), { orderBy, limit });
}

describe('ProactiveDeckService', () => {
  const morningBriefing = {
    getDailyBriefing: jest.fn(),
    getActiveBlockersForOrganization: jest.fn(),
  };
  const ai = {
    isAvailable: jest.fn(),
    generateStructuredOutput: jest.fn(),
  };
  const config = {
    get: jest.fn(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    ai.isAvailable.mockReturnValue(false);
    config.get.mockReturnValue(undefined);
    morningBriefing.getDailyBriefing.mockResolvedValue({
      id: 'brief_1',
      profile: 'pm',
      profileLabel: 'Product Manager',
      title: 'Morning Briefing',
      localDate: '2026-05-29',
      timezone: 'UTC',
      generatedAt: new Date().toISOString(),
      freshness: 'generated',
      actions: [],
      activeBlockerCount: 0,
      pendingDecision: null,
    } satisfies DailyBriefingResponse);
    morningBriefing.getActiveBlockersForOrganization.mockResolvedValue([]);
  });

  it('returns cached proactive deck when source hash is unchanged', async () => {
    const cachedDeck = {
      id: 'deck_cached',
      organizationId: 'org_1',
      userId: 'user_1',
      profile: 'pm',
      localDate: '2026-05-29',
      timezone: 'UTC',
      slot: 'morning',
      sourceHash: 'hash_123',
      featuredCard: {
        id: 'calendar:evt_1',
        kind: 'meeting_prep',
        title: 'Standup',
        body: 'Today · 9:00 AM',
        priority: 'normal',
        confidence: 0.7,
        sourceTypes: ['calendar'],
        sources: [{ type: 'calendar', id: 'evt_1', title: 'Standup' }],
        clickTarget: { targetType: 'calendar', targetId: 'evt_1' },
      },
      cards: [],
      projectTaskCards: [],
      generatedAt: new Date('2026-05-29T08:00:00.000Z'),
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    };

    const limit = jest.fn().mockResolvedValueOnce([cachedDeck]);
    const where = jest.fn().mockReturnValue({ limit });
    const from = jest.fn().mockReturnValue({ where });
    const select = jest.fn().mockReturnValue({ from });
    const execute = jest.fn().mockResolvedValue({
      rows: [{ calendar_count: 1, task_count: 0, slack_count: 0, integration_count: 0 }],
    });
    const drizzle = { db: { select, execute } };
    const service = new ProactiveDeckService(
      drizzle as never,
      morningBriefing as never,
      ai as never,
      config as never,
    );

    jest.spyOn(service as unknown as { buildSourceHash: () => Promise<string> }, 'buildSourceHash')
      .mockResolvedValue('hash_123');

    const result = await service.getProactiveDeck({
      userId: 'user_1',
      organizationId: 'org_1',
      profile: 'pm',
      timezone: 'UTC',
    });

    expect(result.freshness).toBe('cached');
    expect(result.featuredCard?.title).toBe('Standup');
    expect(morningBriefing.getDailyBriefing).not.toHaveBeenCalled();
  });

  it('generates deck with calendar attendee rich content in the pipeline', async () => {
    const calendarEvent = {
      id: 'evt_cal_1',
      title: 'Customer Review',
      startTime: new Date(Date.now() + 2 * 60 * 60 * 1000),
      endTime: new Date(Date.now() + 3 * 60 * 60 * 1000),
      location: 'Zoom',
      meetingUrl: 'https://meet.example/zoom',
      attendees: ['alice@acme.com', 'bob@acme.com', 'carol@acme.com'],
      attendeeProfiles: [
        { email: 'alice@acme.com', displayName: 'Alice', avatarUrl: null },
        { email: 'bob@acme.com', displayName: 'Bob', avatarUrl: null },
        { email: 'carol@acme.com', displayName: 'Carol', avatarUrl: null },
      ],
      isDismissed: false,
      userId: 'user_1',
      organizationId: 'org_1',
    };

    const limit = jest.fn();
    limit
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([calendarEvent])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    const orderBy = jest.fn().mockReturnValue({ limit });
    const where = jest
      .fn()
      .mockReturnValueOnce(mockWhere([]))
      .mockReturnValueOnce(Object.assign(Promise.resolve([]), { orderBy, limit }))
      .mockReturnValue(mockWhere([]));
    const from = jest.fn().mockReturnValue({ where });
    const select = jest.fn().mockReturnValue({ from });
    const execute = jest.fn().mockResolvedValue({
      rows: [
        {
          calendar_count: 1,
          task_count: 0,
          slack_count: 0,
          integration_count: 0,
        },
        { rows: [] },
      ],
    });

    const generatedDeck: ProactiveDeckResponse = {
      id: 'deck_new',
      profile: 'pm',
      profileLabel: 'Product Manager',
      localDate: '2026-05-29',
      timezone: 'UTC',
      slot: 'morning',
      generatedAt: new Date().toISOString(),
      freshness: 'generated',
      featuredCard: null,
      cards: [],
      projectTaskCards: [],
    };

    const insert = createInsertReturningMock({
      id: 'deck_new',
      profile: 'pm',
      localDate: '2026-05-29',
      timezone: 'UTC',
      slot: 'morning',
      generatedAt: new Date(),
      featuredCard: null,
      cards: [],
      projectTaskCards: [],
    });

    insert.returning.mockResolvedValue([
      {
        id: 'deck_new',
        profile: 'pm',
        localDate: '2026-05-29',
        timezone: 'UTC',
        slot: 'morning',
        generatedAt: new Date(),
        featuredCard: {
          id: 'calendar:evt_cal_1',
          kind: 'meeting_prep',
          title: 'Prep for Customer Review',
          body: 'Today · 3 attendees',
          priority: 'high',
          confidence: 0.82,
          sourceTypes: ['calendar'],
          sources: [{ type: 'calendar', id: 'evt_cal_1', title: 'Customer Review' }],
          richContent: {
            calendar: {
              eventId: 'evt_cal_1',
              title: 'Customer Review',
              attendeeCount: 3,
              attendees: [
                { email: 'alice@acme.com', displayName: 'Alice', avatarUrl: null },
                { email: 'bob@acme.com', displayName: 'Bob', avatarUrl: null },
                { email: 'carol@acme.com', displayName: 'Carol', avatarUrl: null },
              ],
              timeLabel: 'Today · 11:00 AM',
              dateLabel: 'Today',
              startTime: calendarEvent.startTime.toISOString(),
              endTime: calendarEvent.endTime.toISOString(),
              location: 'Zoom',
              meetingUrl: calendarEvent.meetingUrl,
            },
          },
          clickTarget: { targetType: 'calendar', targetId: 'evt_cal_1' },
        },
        cards: [],
        projectTaskCards: [],
      },
    ]);

    const drizzle = {
      db: {
        select,
        execute,
        insert: insert.insert,
      },
    };

    const service = new ProactiveDeckService(
      drizzle as never,
      morningBriefing as never,
      ai as never,
      config as never,
    );

    jest.spyOn(service as unknown as { buildSourceHash: () => Promise<string> }, 'buildSourceHash')
      .mockResolvedValue('hash_new');

    const result = await service.getProactiveDeck({
      userId: 'user_1',
      organizationId: 'org_1',
      profile: 'pm',
      timezone: 'UTC',
      uiLayout: 'bento-grid',
    });

    expect(result.freshness).toBe('generated');
    expect(morningBriefing.getDailyBriefing).toHaveBeenCalled();
    expect(result.featuredCard?.id).toBe('calendar:evt_cal_1');
    expect(result.featuredCard?.richContent?.calendar?.attendeeCount).toBe(3);
    expect(result.featuredCard?.richContent?.calendar?.attendees).toHaveLength(3);
  });

  it('signs the internal context header when fetching the task service sprint summary', async () => {
    const internalKey = 'test-internal-key';
    config.get.mockImplementation((key: string) => {
      if (key === 'INTERNAL_SERVICE_KEY') return internalKey;
      if (key === 'TASK_SERVICE_URL') return 'http://task.internal:3004';
      return undefined;
    });

    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          sprintStatus: 'Cycle 5 · 3 days left',
          sprintDetail: '10 open · 4 in progress · ends Fri',
          daysRemaining: 3,
          openIssueCount: 10,
          inProgressCount: 4,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const service = new ProactiveDeckService(
      {} as never,
      morningBriefing as never,
      ai as never,
      config as never,
    );

    const summary = await (
      service as unknown as {
        fetchProjectSprintSummary: (input: {
          organizationId: string;
          userId: string;
          projectId: string;
          providerType: string;
        }) => Promise<{ sprintStatus: string }>;
      }
    ).fetchProjectSprintSummary({
      organizationId: 'org_1',
      userId: 'user_1',
      projectId: 'team_123',
      providerType: 'LINEAR',
    });

    expect(summary.sprintStatus).toBe('Cycle 5 · 3 days left');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [, requestInit] = fetchMock.mock.calls[0];
    const headers = (requestInit?.headers ?? {}) as Record<string, string>;
    expect(headers['x-internal-service-key']).toBe(internalKey);
    expect(headers['x-organization-id']).toBe('org_1');
    expect(headers['x-provider-type']).toBe('LINEAR');

    const signed = headers['x-collabute-internal-context'];
    expect(signed).toBeDefined();

    const [encodedPayload, signature] = signed.split('.');
    const expectedSignature = createHmac('sha256', internalKey)
      .update(encodedPayload)
      .digest('base64url');
    expect(signature).toBe(expectedSignature);

    const payload = JSON.parse(
      Buffer.from(encodedPayload, 'base64url').toString('utf8'),
    ) as { organizationId?: string; userId?: string; iat?: number; exp?: number };
    expect(payload.organizationId).toBe('org_1');
    expect(payload.userId).toBe('user_1');
    expect(typeof payload.iat).toBe('number');
    expect(typeof payload.exp).toBe('number');

    fetchMock.mockRestore();
  });
});
