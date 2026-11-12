import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { MorningBriefingService } from './morning-briefing.service';
import type { MorningBriefingAction } from '../insight-engine.types';

function createSelectLimitMock<T>(rows: T[]) {
  const limit = jest.fn().mockResolvedValue(rows);
  const where = jest.fn().mockReturnValue({ limit });
  const from = jest.fn().mockReturnValue({ where });
  const select = jest.fn().mockReturnValue({ from });
  return { select, from, where, limit };
}

const dialect = new PgDialect();
const sqlText = (query: unknown) => dialect.sqlToQuery(query as SQL).sql;

function createInsertReturningMock<T>(row: T) {
  const returning = jest.fn().mockResolvedValue([row]);
  const onConflictDoUpdate = jest.fn().mockReturnValue({ returning });
  const values = jest.fn().mockReturnValue({ onConflictDoUpdate });
  const insert = jest.fn().mockReturnValue({ values });
  return { insert, values, onConflictDoUpdate, returning };
}

describe('MorningBriefingService', () => {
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
      sourceHash: 'hash_123',
    };
    const cacheSelect = createSelectLimitMock([cached]);
    const drizzle = { db: { select: cacheSelect.select } };
    const service = new MorningBriefingService(
      drizzle as never,
      decisions as never,
      topics as never,
      ai as never,
    );
    jest
      .spyOn(service as unknown as { buildSourceHash: () => Promise<string> }, 'buildSourceHash')
      .mockResolvedValue('hash_123');

    const result = await service.getDailyBriefing({
      userId: 'user_1',
      organizationId: 'org_1',
      profile: 'pm',
      timezone: 'UTC',
    });

    expect(result.freshness).toBe('cached');
    expect(result.actions).toEqual([cachedAction]);
  });

  it('regenerates a valid cached briefing when task evidence changes', async () => {
    const cached = {
      id: 'brief_old',
      localDate: '2026-05-29',
      timezone: 'UTC',
      generatedAt: new Date('2026-05-29T08:00:00.000Z'),
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      sourceHash: 'old_hash',
      actions: [],
      activeBlockerCount: 0,
      pendingDecision: null,
      profile: 'pm',
    };
    const limit = jest.fn().mockResolvedValueOnce([cached]).mockResolvedValue([]);
    const orderBy = jest.fn().mockReturnValue({ limit });
    const where = jest.fn().mockReturnValue({ orderBy, limit });
    const from = jest.fn().mockReturnValue({ where });
    const select = jest.fn().mockReturnValue({ from });
    const insert = jest.fn().mockReturnValue({
      values: jest.fn().mockImplementation((values: Record<string, unknown>) => ({
        onConflictDoUpdate: jest.fn().mockReturnValue({
          returning: jest.fn().mockResolvedValue([{ id: 'brief_new', ...values }]),
        }),
      })),
    });
    const service = new MorningBriefingService(
      {
        db: {
          select,
          execute: jest.fn().mockResolvedValue({ rows: [] }),
          insert,
        },
      } as never,
      decisions as never,
      topics as never,
      ai as never,
    );
    jest
      .spyOn(service as unknown as { buildSourceHash: () => Promise<string> }, 'buildSourceHash')
      .mockResolvedValue('new_hash');

    const result = await service.getDailyBriefing({
      userId: 'user_1',
      organizationId: 'org_1',
      profile: 'pm',
      timezone: 'UTC',
    });

    expect(result.freshness).toBe('generated');
    expect(insert).toHaveBeenCalledTimes(1);
  });

  it('generates deterministic actions from graph blockers when AI is unavailable', async () => {
    const limit = jest.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    const orderBy = jest.fn().mockReturnValue({ limit });
    const where = jest.fn().mockReturnValue({ orderBy, limit });
    const from = jest.fn().mockReturnValue({ where });
    const select = jest.fn().mockReturnValue({ from });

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

    const execute = jest.fn(async (query: unknown) => {
      const text = sqlText(query);
      if (text.includes('from context_blocker_signals')) {
        return {
          rows: [
            {
              id: 'blocker_1',
              title: 'API migration blocked',
              description: 'Waiting on infra approval',
              severity: 'high',
              sourceType: 'Meeting',
              sourceId: 'meeting_1',
              sourceTitle: 'Platform sync',
              sourceUrl: null,
              detectedAt: '2026-05-28T10:00:00.000Z',
            },
          ],
        };
      }
      if (text.includes('from meetings') && text.includes('limit 1')) {
        return {
          rows: [
            {
              id: 'meeting_1',
              title: 'Platform sync',
              start_time: '2026-05-28T09:00:00.000Z',
            },
          ],
        };
      }
      return { rows: [] };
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
        execute,
        insert: insert.insert,
      },
    };

    const service = new MorningBriefingService(
      drizzle as never,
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

  it('raises an evidence-backed action for an unattended Linear backlog', async () => {
    const limit = jest.fn().mockResolvedValue([]);
    const orderBy = jest.fn().mockReturnValue({ limit });
    const where = jest.fn().mockReturnValue({ orderBy, limit });
    const from = jest.fn().mockReturnValue({ where });
    const select = jest.fn().mockReturnValue({ from });
    const backlogRows = {
      rows: [
        {
          provider_type: 'LINEAR',
          project_id: 'project_1',
          project_name: 'Collabute',
          open_count: 533,
          no_due_count: 416,
          unassigned_count: 87,
          unassigned_no_due_count: 81,
          stale_unattended_count: 79,
          representative_tasks: [
            {
              id: 'task_1',
              externalKey: 'COL-1',
              title: 'Define release owner',
              url: 'https://linear.app/collabute/issue/COL-1',
            },
          ],
        },
      ],
    };
    const execute = jest.fn(async (query: unknown) => {
      const text = sqlText(query);
      if (text.includes('context_blocker_signals') || text.includes('context_decision_requests')) {
        return { rows: [] };
      }
      return backlogRows;
    });
    const insert = jest.fn().mockReturnValue({
      values: jest.fn().mockImplementation((values: Record<string, unknown>) => ({
        onConflictDoUpdate: jest.fn().mockReturnValue({
          returning: jest.fn().mockResolvedValue([{ id: 'brief_backlog', ...values }]),
        }),
      })),
    });

    const service = new MorningBriefingService(
      { db: { select, execute, insert } } as never,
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

    expect(result.actions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'backlog-risk:LINEAR:project_1',
          actionType: 'triage_backlog',
          title: 'Triage 81 ownerless tasks without due dates in Collabute',
          reason: '81 tasks have no assignee or due date; 79 have not moved in 30+ days.',
          cta: expect.objectContaining({ targetType: 'chat' }),
          sources: [
            expect.objectContaining({
              type: 'task',
              id: 'task_1',
              title: 'COL-1: Define release owner',
            }),
          ],
        }),
      ]),
    );
  });

  it('returns an empty briefing when there is nothing to report and no cache', async () => {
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
        execute: jest.fn().mockResolvedValue({ rows: [] }),
        insert: insert.insert,
      },
    };
    const service = new MorningBriefingService(
      drizzle as never,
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
