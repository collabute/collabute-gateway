import { ContextGraphConsumerService } from './context-graph-consumer.service';

describe('ContextGraphConsumerService', () => {
  function createService() {
    const redis = {
      isAvailable: jest.fn(() => true),
      subscribe: jest.fn(),
      unsubscribe: jest.fn(),
    };
    const graphDb = {
      runWriteQuery: jest.fn(async () => ({})),
      isAvailable: jest.fn(() => true),
    };
    const memoryLifecycle = {};
    const orgContext = {
      onMeetingCompleted: jest.fn(),
    };

    const service = new ContextGraphConsumerService(
      redis as never,
      graphDb as never,
      memoryLifecycle as never,
      orgContext as never,
    );

    return { service, redis, graphDb, orgContext };
  }

  it('persists speakerId and creates a SPOKE edge for attributed transcript segments', async () => {
    const { service, graphDb, orgContext } = createService();

    const serviceInternals = service as unknown as {
      handleMeetingCompleted: (event: unknown) => Promise<void>;
    };
    await serviceInternals.handleMeetingCompleted({
      type: 'meeting.completed',
      timestamp: new Date().toISOString(),
      data: {
        meetingId: 'meeting-1',
        organizationId: 'org-1',
        title: 'Planning sync',
        startTime: '2026-03-26T10:00:00.000Z',
        endTime: '2026-03-26T10:30:00.000Z',
        participantIds: ['user-self', 'user-counterpart'],
        transcriptSegments: [
          {
            id: 'segment-1',
            text: 'I can take that action item.',
            speakerLabel: 'me',
            speakerId: 'user-self',
            startTime: 1,
            endTime: 2,
          },
        ],
      },
    });

    expect(graphDb.runWriteQuery).toHaveBeenCalledTimes(4);

    const segmentCall = (graphDb.runWriteQuery as jest.Mock).mock.calls.slice(-1)[0];
    const segmentQuery = segmentCall[0] as string;
    const segmentParams = segmentCall[1] as {
      meetingId: string;
      segments: Array<{ speakerId: string | null }>;
    };

    expect(segmentQuery).toContain('speakerId: seg.speakerId');
    expect(segmentQuery).toContain('MERGE (u)-[:SPOKE]->(s)');
    expect(segmentParams.meetingId).toBe('meeting-1');
    expect(segmentParams.segments[0]).toMatchObject({ speakerId: 'user-self' });
    expect(orgContext.onMeetingCompleted).toHaveBeenCalledWith('org-1');
  });

  it('keeps transcript segments backward compatible when speakerId is absent', async () => {
    const { service, graphDb } = createService();

    const serviceInternals = service as unknown as {
      handleMeetingCompleted: (event: unknown) => Promise<void>;
    };
    await serviceInternals.handleMeetingCompleted({
      type: 'meeting.completed',
      timestamp: new Date().toISOString(),
      data: {
        meetingId: 'meeting-2',
        organizationId: 'org-1',
        title: 'Planning sync',
        startTime: '2026-03-26T11:00:00.000Z',
        endTime: '2026-03-26T11:30:00.000Z',
        participantIds: [],
        transcriptSegments: [
          {
            id: 'segment-2',
            text: 'Sounds good.',
            speakerLabel: 'them-0',
            startTime: 1,
            endTime: 2,
          },
        ],
      },
    });

    expect(graphDb.runWriteQuery).toHaveBeenCalledTimes(2);

    const segmentCall = (graphDb.runWriteQuery as jest.Mock).mock.calls.slice(-1)[0];
    const segmentQuery = segmentCall[0] as string;
    const segmentParams = segmentCall[1] as {
      segments: Array<{ speakerId: string | null }>;
    };

    expect(segmentQuery).toContain('speakerId: seg.speakerId');
    expect(segmentQuery).toContain('MERGE (u)-[:SPOKE]->(s)');
    expect(segmentParams.segments[0]).toMatchObject({ speakerId: null });
  });

  it('creates action without null literal properties when targetType and targetId are omitted', async () => {
    const { service, graphDb } = createService();

    const serviceInternals = service as unknown as {
      handleUserAction: (event: unknown) => Promise<void>;
    };
    await serviceInternals.handleUserAction({
      type: 'user.action',
      timestamp: new Date().toISOString(),
      data: {
        id: 'action-1',
        userId: 'user-1',
        organizationId: 'org-1',
        actionType: 'behavior.navigation.page_view',
      },
    });

    expect(graphDb.runWriteQuery).toHaveBeenCalledTimes(1);

    const actionCall = (graphDb.runWriteQuery as jest.Mock).mock.calls[0];
    const actionQuery = actionCall[0] as string;
    const actionParams = actionCall[1] as {
      targetType: string | null;
      targetId: string | null;
      metadata: string | null;
    };

    expect(actionQuery).not.toContain('targetType: $targetType');
    expect(actionQuery).not.toContain('targetId: $targetId');
    expect(actionQuery).toContain('FOREACH (_ IN CASE WHEN $targetType IS NOT NULL');
    expect(actionParams.targetType).toBeNull();
    expect(actionParams.targetId).toBeNull();
    expect(actionParams.metadata).toBeNull();
  });
});
