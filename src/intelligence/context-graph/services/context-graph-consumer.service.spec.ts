import { ContextGraphConsumerService } from './context-graph-consumer.service';
import {
  contextBlockerSignals,
  contextDecisionRequests,
  contextDecisions,
} from '@/database/schema/context-memory';

describe('ContextGraphConsumerService', () => {
  function createService() {
    const redis = {
      isAvailable: jest.fn(() => true),
      subscribe: jest.fn(),
      unsubscribe: jest.fn(),
    };
    const onConflictDoUpdate = jest.fn().mockResolvedValue(undefined);
    const onConflictDoNothing = jest.fn().mockResolvedValue(undefined);
    const values = jest.fn(() => ({ onConflictDoUpdate, onConflictDoNothing }));
    const insert = jest.fn(() => ({ values }));
    const orgContext = {
      onMeetingCompleted: jest.fn(),
      onDecisionExtracted: jest.fn(),
      onSuggestionReviewed: jest.fn(),
    };
    const service = new ContextGraphConsumerService(
      redis as never,
      { db: { insert } } as never,
      orgContext as never,
    );
    const process = (event: unknown) =>
      (service as unknown as { processEvent: (e: unknown) => Promise<void> }).processEvent(event);
    return {
      service,
      redis,
      insert,
      values,
      onConflictDoUpdate,
      onConflictDoNothing,
      orgContext,
      process,
    };
  }

  it('subscribes to the context events channel', async () => {
    const { service, redis } = createService();
    await service.onModuleInit();
    expect(redis.subscribe).toHaveBeenCalledWith('context-graph-events', expect.any(Function));
  });

  it('stores an extracted decision in Postgres, long tier when confident', async () => {
    const { insert, values, onConflictDoUpdate, orgContext, process } = createService();

    await process({
      type: 'decision.extracted',
      timestamp: '2026-11-10T10:00:00.000Z',
      data: {
        id: 'dec_1',
        organizationId: 'org_1',
        title: 'Ship Friday',
        decisionType: 'release',
        confidence: 0.8,
        sourceType: 'meeting',
        sourceId: 'mtg_1',
        agreedByUserIds: ['u2'],
      },
    });

    expect(insert).toHaveBeenCalledWith(contextDecisions);
    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'dec_1',
        organizationId: 'org_1',
        memoryTier: 'long',
        sourceId: 'mtg_1',
        agreedByUserIds: ['u2'],
        embedding: null,
      }),
    );
    const [{ set }] = onConflictDoUpdate.mock.calls[0];
    expect(set).not.toHaveProperty('madeAt');
    expect(orgContext.onDecisionExtracted).toHaveBeenCalledWith('org_1');
  });

  it('keeps low-confidence decisions in the short tier', async () => {
    const { values, process } = createService();
    await process({
      type: 'decision.extracted',
      timestamp: '2026-11-10T10:00:00.000Z',
      data: {
        id: 'd',
        organizationId: 'o',
        title: 't',
        decisionType: 'x',
        confidence: 0.3,
        sourceType: 'slack',
      },
    });
    expect(values).toHaveBeenCalledWith(expect.objectContaining({ memoryTier: 'short' }));
  });

  it('stores blocker signals and decision requests', async () => {
    const { insert, values, process } = createService();

    await process({
      type: 'blocker.signal',
      timestamp: '2026-11-10T10:00:00.000Z',
      data: {
        id: 'b1',
        organizationId: 'org_1',
        title: 'Blocked',
        severity: 'high',
        sourceId: 'task_1',
      },
    });
    await process({
      type: 'decision.requested',
      timestamp: '2026-11-10T11:00:00.000Z',
      data: {
        id: 'r1',
        organizationId: 'org_1',
        title: 'Pick a vendor',
        requestedForUserId: 'u1',
      },
    });

    expect(insert).toHaveBeenCalledWith(contextBlockerSignals);
    expect(insert).toHaveBeenCalledWith(contextDecisionRequests);
    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'b1',
        status: 'ACTIVE',
        detectedAt: new Date('2026-11-10T10:00:00.000Z'),
      }),
    );
    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'r1',
        status: 'OPEN',
        requestedForUserId: 'u1',
      }),
    );
  });

  it('records a suggestion outcome once', async () => {
    const { values, onConflictDoNothing, process } = createService();
    await process({
      type: 'suggestion.reviewed',
      timestamp: '2026-11-10T10:00:00.000Z',
      data: {
        suggestionId: 's1',
        organizationId: 'org_1',
        userId: 'u1',
        action: 'accepted',
      },
    });
    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({ id: 's1_outcome', action: 'accepted' }),
    );
    expect(onConflictDoNothing).toHaveBeenCalled();
  });

  it('refreshes org context on meeting completion and ignores other events', async () => {
    const { insert, orgContext, process } = createService();
    await process({
      type: 'meeting.completed',
      timestamp: '',
      data: { organizationId: 'org_1' },
    });
    await process({ type: 'user.action', timestamp: '', data: {} });
    expect(orgContext.onMeetingCompleted).toHaveBeenCalledWith('org_1');
    expect(insert).not.toHaveBeenCalled();
  });

  it('does not throw when a write fails', async () => {
    const { onConflictDoUpdate, process } = createService();
    onConflictDoUpdate.mockRejectedValueOnce(new Error('pg down'));
    await expect(
      process({
        type: 'blocker.signal',
        timestamp: '2026-11-10T10:00:00.000Z',
        data: {
          id: 'b1',
          organizationId: 'org_1',
          title: 'x',
          severity: 'low',
        },
      }),
    ).resolves.toBeUndefined();
  });
});
