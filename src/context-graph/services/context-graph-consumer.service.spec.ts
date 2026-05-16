import { ContextGraphConsumerService } from './context-graph-consumer.service';

describe('ContextGraphConsumerService', () => {
  function createService() {
    const redis = {
      isAvailable: jest.fn(() => true),
      subscribe: jest.fn(),
      unsubscribe: jest.fn(),
    };
    const neo4j = {
      runWriteQuery: jest.fn(async () => ({})),
      isAvailable: jest.fn(() => true),
    };
    const memoryLifecycle = {};
    const orgContext = {
      onMeetingCompleted: jest.fn(),
    };

    const service = new ContextGraphConsumerService(
      redis as never,
      neo4j as never,
      memoryLifecycle as never,
      orgContext as never,
    );

    return { service, redis, neo4j, orgContext };
  }

  it('persists speakerId and creates a SPOKE edge for attributed transcript segments', async () => {
    const { service, neo4j, orgContext } = createService();

    await (service as any).handleMeetingCompleted({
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

    expect(neo4j.runWriteQuery).toHaveBeenCalledTimes(4);

    const segmentCall = (neo4j.runWriteQuery as jest.Mock).mock.calls.slice(-1)[0];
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
    const { service, neo4j } = createService();

    await (service as any).handleMeetingCompleted({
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

    expect(neo4j.runWriteQuery).toHaveBeenCalledTimes(2);

    const segmentCall = (neo4j.runWriteQuery as jest.Mock).mock.calls.slice(-1)[0];
    const segmentQuery = segmentCall[0] as string;
    const segmentParams = segmentCall[1] as {
      segments: Array<{ speakerId: string | null }>;
    };

    expect(segmentQuery).toContain('speakerId: seg.speakerId');
    expect(segmentQuery).toContain('MERGE (u)-[:SPOKE]->(s)');
    expect(segmentParams.segments[0]).toMatchObject({ speakerId: null });
  });
});
