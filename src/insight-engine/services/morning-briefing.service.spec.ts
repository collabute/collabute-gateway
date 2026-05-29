import { describe, expect, it, jest, beforeEach } from 'bun:test';
import { MorningBriefingService } from './morning-briefing.service';
import type { MorningBriefingAction } from '../insight-engine.types';

function createSelectLimitMock<T>(rows: T[]) {
  const limit = jest.fn().mockResolvedValue(rows);
  const where = jest.fn().mockReturnValue({ limit });
  const from = jest.fn().mockReturnValue({ where });
  const select = jest.fn().mockReturnValue({ from });
  return { select, from, where, limit };
}

function createInsertReturningMock<T>(row: T) {
  const returning = jest.fn().mockResolvedValue([row]);
  const onConflictDoUpdate = jest.fn().mockReturnValue({ returning });
  const values = jest.fn().mockReturnValue({ onConflictDoUpdate });
  const insert = jest.fn().mockReturnValue({ values });
  return { insert, values, onConflictDoUpdate, returning };
}

describe('MorningBriefingService', () => {
  const graphDb = {
    isAvailable: jest.fn(),
    runQuery: jest.fn(),
  };
  const decisions = {
    listDecisions: jest.fn(),
  };
  const topics = {
    getTopicClusters: jest.fn(),
  };
  const ai = {
    isAvailable: jest.fn(),
    generateStructuredOutput: jest.fn(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    graphDb.isAvailable.mockReturnValue(true);
    decisions.listDecisions.mockResolvedValue([]);
    topics.getTopicClusters.mockResolvedValue([]);
    ai.isAvailable.mockReturnValue(false);
  });

  it('returns cached daily briefing when cache is still valid', async () => {
    const cachedAction: MorningBriefingAction = {
      id: 'task:task_1',
      title: 'Review ENG-12',
      reason: 'Overdue task',
      priority: 'high',
      actionType: 'prioritize_task',
      cta: { label: 'Open task', targetType: 'task', targetId: 'task_1' },
      sources: [{ type: 'task', id: 'task_1', title: 'ENG-12' }],
      confidence: 0.8,
    };
    const cached = {
      id: 'brief_1',
      localDate: '2026-05-29',
      timezone: 'UTC',
      generatedAt: new Date('2026-05-29T08:00:00.000Z'),
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      actions: [cachedAction],
      activeBlockerCount: 0,
      pendingDecision: null,
      profile: 'pm',
    };
    const cacheSelect = createSelectLimitMock([cached]);
    const drizzle = { db: { select: cacheSelect.select } };
    const service = new MorningBriefingService(
      drizzle as never,
      graphDb as never,
      decisions as never,
      topics as never,
      ai as never,
    );

    const result = await service.getDailyBriefing({
      userId: 'user_1',
      organizationId: 'org_1',
      profile: 'pm',
      timezone: 'UTC',
    });

    expect(result.freshness).toBe('cached');
    expect(result.actions).toEqual([cachedAction]);
    expect(graphDb.runQuery).not.toHaveBeenCalled();
  });

  it('generates deterministic actions from graph blockers when AI is unavailable', async () => {
    const limit = jest
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    const orderBy = jest.fn().mockReturnValue({ limit });
    const where = jest.fn().mockReturnValue({ orderBy, limit });
    const from = jest.fn().mockReturnValue({ where });
    const select = jest.fn().mockReturnValue({ from     });

    const insert = createInsertReturningMock({
      id: 'brief_new',
      localDate: '2026-05-29',
      timezone: 'UTC',
      generatedAt: new Date('2026-05-29T09:00:00.000Z'),
      expiresAt: new Date('2026-05-30T09:00:00.000Z'),
      actions: [],
      activeBlockerCount: 1,
      pendingDecision: null,
      profile: 'pm',
    });

    graphDb.runQuery.mockImplementation(async (query: string) => {
      if (query.includes('DecisionRequest')) {
        return { records: [] };
      }
      return {
        records: [
          {
            toObject: () => ({
              id: 'blocker_1',
              title: 'API migration blocked',
              description: 'Waiting on infra approval',
              severity: 'high',
              sourceType: 'Meeting',
              sourceId: 'meeting_1',
              sourceTitle: 'Platform sync',
              sourceUrl: null,
              detectedAt: '2026-05-28T10:00:00.000Z',
            }),
          },
        ],
      };
    });

    insert.returning.mockResolvedValue([
      {
        id: 'brief_new',
        localDate: '2026-05-29',
        timezone: 'UTC',
        generatedAt: new Date('2026-05-29T09:00:00.000Z'),
        expiresAt: new Date('2026-05-30T09:00:00.000Z'),
        actions: [
          {
            id: 'blocker:blocker_1',
            title: 'API migration blocked',
            reason: 'Waiting on infra approval',
            priority: 'urgent',
            actionType: 'review_blocker',
            cta: {
              label: 'Open meeting',
              targetType: 'meeting',
              targetId: 'meeting_1',
            },
            sources: [
              { type: 'blocker', id: 'blocker_1', title: 'API migration blocked' },
              { type: 'meeting', id: 'meeting_1', title: 'Platform sync' },
            ],
            confidence: 0.9,
          },
        ],
        activeBlockerCount: 1,
        pendingDecision: null,
        profile: 'pm',
      },
    ]);

    const drizzle = {
      db: {
        select,
        insert: insert.insert,
      },
    };

    const service = new MorningBriefingService(
      drizzle as never,
      graphDb as never,
      decisions as never,
      topics as never,
      ai as never,
    );

    const result = await service.getDailyBriefing({
      userId: 'user_1',
      organizationId: 'org_1',
      profile: 'pm',
      timezone: 'UTC',
    });

    expect(result.freshness).toBe('generated');
    expect(result.activeBlockerCount).toBe(1);
    expect(result.actions[0]?.id).toBe('blocker:blocker_1');
    expect(result.actions[0]?.cta.targetType).toBe('meeting');
    expect(ai.generateStructuredOutput).not.toHaveBeenCalled();
  });

  it('returns empty briefing when graph is unavailable and there is no cache', async () => {
    graphDb.isAvailable.mockReturnValue(false);
    const limit = jest.fn().mockResolvedValueOnce([]);
    const where = jest.fn().mockReturnValue({ limit });
    const from = jest.fn().mockReturnValue({ where });
    const select = jest.fn().mockReturnValue({ from });
    const insert = createInsertReturningMock({
      id: 'brief_empty',
      localDate: '2026-05-29',
      timezone: 'UTC',
      generatedAt: new Date(),
      expiresAt: new Date(Date.now() + 86400000),
      actions: [],
      activeBlockerCount: 0,
      pendingDecision: null,
      profile: 'pm',
    });
    const drizzle = {
      db: {
        select,
        insert: insert.insert,
      },
    };
    const service = new MorningBriefingService(
      drizzle as never,
      graphDb as never,
      decisions as never,
      topics as never,
      ai as never,
    );

    const result = await service.getDailyBriefing({
      userId: 'user_1',
      organizationId: 'org_1',
      profile: 'pm',
      timezone: 'UTC',
    });

    expect(result.actions).toEqual([]);
    expect(result.activeBlockerCount).toBe(0);
  });
});
