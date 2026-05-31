import {
  GATEWAY_ANALYTICS_EVENTS,
  buildPreferenceAnalyticsSignature,
  hasMeaningfulPreferences,
  inferPatternEvents,
} from './collabute-analytics';

describe('collabute analytics helpers', () => {
  it('sorts preference signatures so equivalent inputs dedupe cleanly', () => {
    const left = {
      acceptanceRateByRule: { b: 0.9, a: 0.1 },
      skipCountByRule: { b: 1, a: 4 },
      sendCountByRule: { b: 9, a: 1 },
      totalSkips: 5,
      totalSends: 10,
      suppressedRules: ['b', 'a'],
      boostedRules: ['d', 'c'],
    };
    const right = {
      acceptanceRateByRule: { a: 0.1, b: 0.9 },
      skipCountByRule: { a: 4, b: 1 },
      sendCountByRule: { a: 1, b: 9 },
      totalSkips: 5,
      totalSends: 10,
      suppressedRules: ['a', 'b'],
      boostedRules: ['c', 'd'],
    };

    expect(buildPreferenceAnalyticsSignature(left)).toBe(buildPreferenceAnalyticsSignature(right));
    expect(hasMeaningfulPreferences(left)).toBe(true);
  });

  it('infers only the conservative pattern events from digest and team insight signals', () => {
    const events = inferPatternEvents({
      digest: {
        userId: 'user_123',
        periodStart: new Date().toISOString(),
        periodEnd: new Date().toISOString(),
        meetings: { total: 9, titles: [] },
        decisions: { total: 3, withFollowUp: 1, orphaned: 2 },
        tasks: { created: 1, completed: 0, pending: 6 },
        recurringTopics: [],
        highlights: [],
        recommendations: [],
      },
      teamInsights: {
        organizationId: 'org_123',
        periodStart: new Date().toISOString(),
        periodEnd: new Date().toISOString(),
        meetingEfficiency: {
          totalMeetings: 13,
          totalDecisions: 11,
          decisionsPerMeeting: 0.84,
        },
        followThroughRate: 0.82,
        topicTrends: [],
        orphanedDecisions: [],
        memberActivity: [],
      },
    });

    expect(events).toEqual(
      expect.arrayContaining([
        GATEWAY_ANALYTICS_EVENTS.PATTERN_DETECTED_MEETING_OVERLOAD,
        GATEWAY_ANALYTICS_EVENTS.PATTERN_DETECTED_BLOCKER,
        GATEWAY_ANALYTICS_EVENTS.PATTERN_DETECTED_HIGH_EFFICIENCY,
      ]),
    );
    expect(events).not.toContain(GATEWAY_ANALYTICS_EVENTS.PATTERN_DETECTED_LOW_ENGAGEMENT);
  });
});
