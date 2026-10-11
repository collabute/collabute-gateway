import {
  assembleMeetingTrail,
  nearestDecision,
  threadProgress,
  type MeetingTrailInputs,
  type TrailRunInput,
  type TrailTicketInput,
} from './meeting-trail.assembler';

const NOW = new Date('2026-10-07T12:00:00Z');
const at = (time: string) => new Date(`2026-10-07T${time}Z`);

function inputs(overrides: Partial<MeetingTrailInputs> = {}): MeetingTrailInputs {
  return {
    meetingId: 'meeting_1',
    decisions: [],
    decisionsAvailable: true,
    suggestions: [],
    actions: [],
    tickets: [],
    runs: [],
    meetingMessages: [],
    schedules: [],
    speakers: new Map(),
    now: NOW,
    ...overrides,
  };
}

function ticket(overrides: Partial<TrailTicketInput> = {}): TrailTicketInput {
  return {
    id: 'ext_1',
    externalId: 'lin_abc',
    key: 'COL-184',
    title: 'Let signed-in users through',
    url: 'https://linear.app/acme/issue/COL-184',
    provider: 'LINEAR',
    status: 'IN_PROGRESS',
    assignee: 'Sara Chen',
    createdAt: at('09:28:40'),
    sourceSuggestionId: 'sug_1',
    sourceActionId: null,
    sourceSegmentId: 'seg_9',
    sourceStartTime: 1711,
    ...overrides,
  };
}

function run(overrides: Partial<TrailRunInput> = {}): TrailRunInput {
  return {
    id: 'run_1',
    taskRef: 'ext_1',
    provider: 'cursor',
    status: 'delivered',
    branch: 'cursor/redirect',
    agentUrl: 'https://cursor.com/agents/bc-1',
    repoFullName: 'acme/web',
    createdAt: at('09:40:00'),
    prUrl: 'https://github.com/acme/web/pull/212',
    prNumber: 212,
    prState: 'merged',
    prMergedAt: at('09:56:00'),
    prAdditions: 38,
    prDeletions: 12,
    prChangedFiles: 4,
    ...overrides,
  };
}

const decision = {
  id: 'dec_1',
  title: 'Signed-in users skip the login screen',
  quote: 'Signed-in users skip the login screen and land where they left off.',
  segmentId: 'seg_9',
  startTime: 1711,
};

const suggestion = {
  id: 'sug_1',
  title: 'Fix the post-login redirect',
  quote: 'Sara, can you own it?',
  segmentId: 'seg_10',
  startTime: 1722,
};

describe('assembleMeetingTrail', () => {
  it('follows one decision from the meeting to a merged pull request', () => {
    const trail = assembleMeetingTrail(
      inputs({
        decisions: [decision],
        suggestions: [suggestion],
        tickets: [ticket()],
        runs: [run()],
        speakers: new Map([['seg_9', 'Behrooz Evans']]),
      }),
    );

    expect(trail.threads).toHaveLength(1);
    const [thread] = trail.threads;
    expect(thread.id).toBe('dec_1');
    expect(thread.origin).toEqual({
      kind: 'decision',
      sourceId: 'dec_1',
      title: decision.title,
      quote: decision.quote,
      speaker: 'Behrooz Evans',
      segmentId: 'seg_9',
      startTime: 1711,
    });
    expect(thread.steps.map((step) => step.type)).toEqual(['ticket', 'agent_run', 'pull_request']);
    expect(thread.steps[2]).toMatchObject({
      state: 'merged',
      number: 212,
      mergedAt: '2026-10-07T09:56:00.000Z',
      additions: 38,
      deletions: 12,
      changedFiles: 4,
    });
  });

  it('keeps a follow-up said far from any decision on its own thread', () => {
    const trail = assembleMeetingTrail(
      inputs({
        decisions: [decision],
        suggestions: [{ ...suggestion, segmentId: 'seg_40', startTime: 2400 }],
        tickets: [ticket()],
      }),
    );

    expect(trail.threads.map((thread) => thread.origin.kind)).toEqual(['follow_up']);
    // The decision has nothing downstream, so it isn't listed.
    expect(trail.threads.some((thread) => thread.id === 'dec_1')).toBe(false);
  });

  it('matches a run launched with the ticket key or provider id', () => {
    for (const taskRef of ['COL-184', 'lin_abc']) {
      const trail = assembleMeetingTrail(
        inputs({ suggestions: [suggestion], tickets: [ticket()], runs: [run({ taskRef })] }),
      );
      expect(trail.threads[0].steps.map((step) => step.type)).toContain('pull_request');
    }
  });

  it('ignores runs for tickets that are not on this meeting', () => {
    const trail = assembleMeetingTrail(
      inputs({ suggestions: [suggestion], tickets: [ticket()], runs: [run({ taskRef: 'other' })] }),
    );
    expect(trail.threads[0].steps.map((step) => step.type)).toEqual(['ticket']);
  });

  it('keeps a ticket whose follow-up row is gone', () => {
    const trail = assembleMeetingTrail(inputs({ tickets: [ticket()] }));
    expect(trail.threads).toHaveLength(1);
    expect(trail.threads[0].origin).toMatchObject({
      kind: 'follow_up',
      sourceId: 'sug_1',
      title: 'Let signed-in users through',
      quote: null,
    });
  });

  it('adds what a dispatched action produced to its thread', () => {
    const trail = assembleMeetingTrail(
      inputs({
        actions: [
          {
            id: 'act_1',
            kind: 'SEND_MESSAGE',
            title: 'Tell Maya the discount is 31%',
            quote: 'Thursday, and the annual discount is thirty-one percent.',
            segmentId: 'seg_20',
            startTime: 151,
            executedAt: at('09:35:00'),
            result: {
              channel: 'slack',
              target: 'Maya Ross',
              messageUrl: 'https://slack.com/archives/D1/p1',
            },
          },
        ],
      }),
    );
    expect(trail.threads[0].origin.kind).toBe('action');
    expect(trail.threads[0].steps).toEqual([
      {
        type: 'message',
        at: '2026-10-07T09:35:00.000Z',
        channel: 'slack',
        target: 'Maya Ross',
        url: 'https://slack.com/archives/D1/p1',
      },
    ]);
  });

  it('lists schedules once: on the action that made them, else for the meeting', () => {
    const schedules = [
      { id: 'sch_1', name: 'Friday wrap', createdAt: at('09:40:00') },
      { id: 'sch_2', name: 'Launch check-in', createdAt: at('09:41:00') },
    ];
    const trail = assembleMeetingTrail(
      inputs({
        schedules,
        actions: [
          {
            id: 'act_2',
            kind: 'CREATE_SCHEDULE',
            title: 'Weekly wrap',
            quote: null,
            segmentId: null,
            startTime: 600,
            executedAt: at('09:40:00'),
            result: { scheduleId: 'sch_1' },
          },
        ],
      }),
    );
    expect(trail.threads[0].steps).toEqual([
      {
        type: 'schedule',
        at: '2026-10-07T09:40:00.000Z',
        scheduleId: 'sch_1',
        name: 'Friday wrap',
      },
    ]);
    expect(trail.meetingSteps).toEqual([
      {
        type: 'schedule',
        at: '2026-10-07T09:41:00.000Z',
        scheduleId: 'sch_2',
        name: 'Launch check-in',
      },
    ]);
  });

  it('orders meeting steps oldest first and threads by how far they got', () => {
    const trail = assembleMeetingTrail(
      inputs({
        suggestions: [
          { ...suggestion, id: 'sug_a', segmentId: 'a', startTime: 10 },
          { ...suggestion, id: 'sug_b', segmentId: 'b', startTime: 900 },
        ],
        tickets: [
          ticket({ id: 'ext_a', externalId: 'x_a', key: 'COL-1', sourceSuggestionId: 'sug_a' }),
          ticket({ id: 'ext_b', externalId: 'x_b', key: 'COL-2', sourceSuggestionId: 'sug_b' }),
        ],
        runs: [run({ taskRef: 'ext_b' })],
        meetingMessages: [
          { channel: 'teams', target: 'Launch', url: null, at: at('10:00:00') },
          { channel: 'slack', target: '#launch', url: null, at: at('09:32:00') },
        ],
      }),
    );
    expect(trail.threads.map((thread) => thread.id)).toEqual(['sug_b', 'sug_a']);
    expect(trail.meetingSteps.map((step) => step.at)).toEqual([
      '2026-10-07T09:32:00.000Z',
      '2026-10-07T10:00:00.000Z',
    ]);
  });

  it('says when decisions could not be loaded', () => {
    expect(assembleMeetingTrail(inputs({ decisionsAvailable: false })).decisionsAvailable).toBe(
      false,
    );
  });
});

describe('nearestDecision', () => {
  const decisions = [
    { ...decision, id: 'early', segmentId: 's1', startTime: 100 },
    { ...decision, id: 'late', segmentId: 's2', startTime: 125 },
  ];

  it('prefers the same transcript segment', () => {
    expect(nearestDecision(decisions, { segmentId: 's2', startTime: 100 })?.id).toBe('late');
  });

  it('otherwise takes the closest decision within 30 seconds', () => {
    expect(nearestDecision(decisions, { segmentId: 'x', startTime: 110 })?.id).toBe('early');
    expect(nearestDecision(decisions, { segmentId: 'x', startTime: 155 })?.id).toBe('late');
    expect(nearestDecision(decisions, { segmentId: 'x', startTime: 156 })).toBeNull();
    expect(nearestDecision(decisions, { segmentId: null, startTime: null })).toBeNull();
  });
});

describe('threadProgress', () => {
  it('ranks a merged pull request above everything else', () => {
    const pr = (state: 'open' | 'closed' | 'merged') => ({
      type: 'pull_request' as const,
      at: '',
      runId: 'r',
      number: 1,
      url: 'u',
      state,
      mergedAt: null,
      additions: null,
      deletions: null,
      changedFiles: null,
    });
    expect(threadProgress({ steps: [pr('merged')] })).toBe(5);
    expect(threadProgress({ steps: [pr('open')] })).toBe(4);
    expect(threadProgress({ steps: [pr('closed')] })).toBe(3);
    expect(threadProgress({ steps: [] })).toBe(0);
  });
});
