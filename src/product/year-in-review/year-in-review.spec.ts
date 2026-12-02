import { PgDialect } from 'drizzle-orm/pg-core';
import {
  actionSource,
  canonicalTimeZone,
  isSelf,
  isTalkMeasurable,
  isValidTimeZone,
  localParts,
  meetingMinutes,
  participantKey,
  personaFor,
  pickActionExamples,
  resolveTimeZone,
  summarizeFlowApps,
  summarizeMeetings,
  summarizePeople,
  summarizeTalk,
  yearBounds,
  yearInReviewCacheKey,
  zonedMidnightUtc,
  type ActionRow,
  type MeetingRow,
  type PeopleRow,
  type TalkRow,
} from './year-in-review';
import { yearInReviewTimezoneSchema, yearInReviewYearSchema } from './year-in-review.controller';
import { buildYearInReviewScope } from './year-in-review.service';

const USER = 'user_me';

function meeting(start: string, minutes: number | null, title: string | null = 'Sync'): MeetingRow {
  const actualStart = new Date(start);
  return {
    title,
    actualStart,
    actualEnd: minutes === null ? null : new Date(actualStart.getTime() + minutes * 60_000),
  };
}

describe('time zones', () => {
  it('validates IANA zones', () => {
    expect(isValidTimeZone('Asia/Tokyo')).toBe(true);
    expect(isValidTimeZone('UTC')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
    expect(isValidTimeZone('')).toBe(false);
    expect(isValidTimeZone(undefined)).toBe(false);
    expect(isValidTimeZone(['Asia/Tokyo'])).toBe(false);
  });

  it('canonicalises zone names and rejects offset zones', () => {
    expect(canonicalTimeZone('asia/tokyo')).toBe('Asia/Tokyo');
    expect(canonicalTimeZone('ASIA/TOKYO')).toBe('Asia/Tokyo');
    expect(canonicalTimeZone(' Asia/Tokyo ')).toBe('Asia/Tokyo');
    expect(canonicalTimeZone('utc')).toBe('UTC');
    expect(canonicalTimeZone('Etc/UTC')).toBe('UTC');
    expect(canonicalTimeZone('US/Pacific')).toBe('America/Los_Angeles');
    expect(canonicalTimeZone('+05:30')).toBeNull();
    expect(canonicalTimeZone('-0800')).toBeNull();
    expect(canonicalTimeZone('UTC+5')).toBeNull();
    expect(isValidTimeZone('+05:30')).toBe(false);
  });

  it('resolves to a canonical zone, skipping offsets to the next option', () => {
    expect(resolveTimeZone('asia/tokyo', 'Europe/Berlin')).toBe('Asia/Tokyo');
    expect(resolveTimeZone(null, 'ASIA/TOKYO')).toBe('Asia/Tokyo');
    expect(resolveTimeZone('+09:00', 'europe/berlin')).toBe('Europe/Berlin');
    expect(resolveTimeZone(null, '+05:30')).toBe('UTC');
  });

  it('prefers the saved zone, then a valid ?tz, then UTC', () => {
    expect(resolveTimeZone('Europe/Berlin', 'Asia/Tokyo')).toBe('Europe/Berlin');
    expect(resolveTimeZone(null, 'Asia/Tokyo')).toBe('Asia/Tokyo');
    expect(resolveTimeZone('Not/AZone', 'Asia/Tokyo')).toBe('Asia/Tokyo');
    expect(resolveTimeZone(null, 'Nope/Nope')).toBe('UTC');
    expect(resolveTimeZone(undefined, undefined)).toBe('UTC');
  });

  it('finds local midnight as a UTC instant', () => {
    expect(zonedMidnightUtc(2026, 1, 1, 'UTC').toISOString()).toBe('2026-01-01T00:00:00.000Z');
    expect(zonedMidnightUtc(2026, 1, 1, 'Asia/Tokyo').toISOString()).toBe(
      '2025-12-31T15:00:00.000Z',
    );
    expect(zonedMidnightUtc(2026, 1, 1, 'America/Los_Angeles').toISOString()).toBe(
      '2026-01-01T08:00:00.000Z',
    );
    expect(zonedMidnightUtc(2026, 1, 1, 'Asia/Kolkata').toISOString()).toBe(
      '2025-12-31T18:30:00.000Z',
    );
    // Across DST: Los Angeles is UTC-7 in July.
    expect(zonedMidnightUtc(2026, 7, 1, 'America/Los_Angeles').toISOString()).toBe(
      '2026-07-01T07:00:00.000Z',
    );
  });

  it('bounds the local year', () => {
    const tokyo = yearBounds(2026, 'Asia/Tokyo');
    expect(tokyo.start.toISOString()).toBe('2025-12-31T15:00:00.000Z');
    expect(tokyo.end.toISOString()).toBe('2026-12-31T15:00:00.000Z');
    const la = yearBounds(2026, 'America/Los_Angeles');
    expect(la.start.toISOString()).toBe('2026-01-01T08:00:00.000Z');
    expect(la.end.toISOString()).toBe('2027-01-01T08:00:00.000Z');
  });

  it('reads local date parts, with 0 = Sunday and midnight as hour 0', () => {
    expect(localParts(new Date('2025-12-31T23:30:00Z'), 'Asia/Tokyo')).toMatchObject({
      year: 2026,
      month: 1,
      day: 1,
      hour: 8,
      weekday: 4, // Thursday
      date: '2026-01-01',
    });
    expect(localParts(new Date('2026-03-01T08:00:00Z'), 'UTC')).toMatchObject({
      hour: 8,
      weekday: 0,
    });
    expect(localParts(new Date('2026-03-02T00:15:00Z'), 'UTC').hour).toBe(0);
  });
});

describe('yearInReviewCacheKey', () => {
  it('changes when the user joins or leaves an org, and ignores order and duplicates', () => {
    const both = yearInReviewCacheKey(USER, 'Asia/Tokyo', ['org_b', 'org_a']);
    expect(yearInReviewCacheKey(USER, 'Asia/Tokyo', ['org_a', 'org_b', 'org_a'])).toBe(both);
    expect(yearInReviewCacheKey(USER, 'Asia/Tokyo', ['org_a'])).not.toBe(both);
    expect(yearInReviewCacheKey(USER, 'Asia/Tokyo', [])).not.toBe(both);
    expect(yearInReviewCacheKey(USER, 'UTC', ['org_a', 'org_b'])).not.toBe(both);
    expect(yearInReviewCacheKey('someone_else', 'Asia/Tokyo', ['org_a', 'org_b'])).not.toBe(both);
  });
});

describe('meetingMinutes', () => {
  const start = new Date('2026-05-01T10:00:00Z');
  const at = (minutes: number) => new Date(start.getTime() + minutes * 60_000);

  it('keeps meetings from 2 minutes to 4 hours', () => {
    expect(meetingMinutes(start, at(2))).toBe(2);
    expect(meetingMinutes(start, at(45))).toBe(45);
    expect(meetingMinutes(start, at(240))).toBe(240);
  });

  it('drops missing ends, false starts and recordings left running', () => {
    expect(meetingMinutes(start, null)).toBeNull();
    expect(meetingMinutes(start, at(1.5))).toBeNull();
    expect(meetingMinutes(start, at(0))).toBeNull();
    expect(meetingMinutes(start, at(-5))).toBeNull();
    expect(meetingMinutes(start, at(241))).toBeNull();
  });
});

describe('summarizeMeetings', () => {
  it('counts a meeting at 2025-12-31T23:30Z in Tokyo as 2026 (January)', () => {
    const summary = summarizeMeetings([meeting('2025-12-31T23:30:00Z', 30)], 'Asia/Tokyo', 2026);
    expect(summary.count).toBe(1);
    expect(summary.perMonth[0]).toBe(1);
    expect(summary.busiestDay).toEqual({ date: '2026-01-01', count: 1 });
    expect(summary.busiestHour).toBe(8);
  });

  it('leaves out a meeting that is still 2025 in Los Angeles though 2026 in UTC', () => {
    // 2026-01-01T07:30Z is 2025-12-31 23:30 in Los Angeles.
    const rows = [meeting('2026-01-01T07:30:00Z', 30)];
    expect(summarizeMeetings(rows, 'America/Los_Angeles', 2026).count).toBe(0);
    expect(summarizeMeetings(rows, 'UTC', 2026).count).toBe(1);
  });

  it('counts a meeting that is 2026 in Los Angeles but 2027 in UTC', () => {
    // 2027-01-01T05:00Z is 2026-12-31 21:00 in Los Angeles.
    const rows = [meeting('2027-01-01T05:00:00Z', 30)];
    const summary = summarizeMeetings(rows, 'America/Los_Angeles', 2026);
    expect(summary.count).toBe(1);
    expect(summary.perMonth[11]).toBe(1);
    expect(summary.busiestDay?.date).toBe('2026-12-31');
    expect(summarizeMeetings(rows, 'UTC', 2026).count).toBe(0);
  });

  it('leaves meetings outside 2 minutes to 4 hours out of every figure', () => {
    const summary = summarizeMeetings(
      [
        meeting('2026-03-03T10:00:00Z', 60, 'Planning'),
        meeting('2026-03-03T11:00:00Z', 1, 'False start'),
        meeting('2026-03-04T09:00:00Z', 300, 'Left running'),
        meeting('2026-04-04T09:00:00Z', null, 'Stuck'),
      ],
      'UTC',
      2026,
    );
    expect(summary.count).toBe(1);
    expect(summary.totalMinutes).toBe(60);
    expect(summary.averageMinutes).toBe(60);
    expect(summary.perMonth.reduce((a, b) => a + b, 0)).toBe(1);
    expect(summary.longest).toEqual({ minutes: 60, title: 'Planning', date: '2026-03-03' });
  });

  it('buckets by month, weekday, hour and day, breaking ties by the earliest', () => {
    const summary = summarizeMeetings(
      [
        meeting('2026-03-02T09:00:00Z', 30), // Monday
        meeting('2026-03-02T14:00:00Z', 90, '  Board review  '),
        meeting('2026-03-03T09:00:00Z', 30), // Tuesday
        meeting('2026-03-03T14:00:00Z', 30),
        meeting('2026-05-05T09:00:00Z', 20, null), // Tuesday
      ],
      'UTC',
      2026,
    );
    expect(summary.count).toBe(5);
    expect(summary.totalMinutes).toBe(200);
    expect(summary.averageMinutes).toBe(40);
    expect(summary.perMonth).toEqual([0, 0, 4, 0, 1, 0, 0, 0, 0, 0, 0, 0]);
    expect(summary.busiestWeekday).toBe(2);
    expect(summary.busiestHour).toBe(9);
    expect(summary.busiestDay).toEqual({ date: '2026-03-02', count: 2 });
    expect(summary.longest).toEqual({ minutes: 90, title: 'Board review', date: '2026-03-02' });
  });

  it('returns empty figures with no meetings', () => {
    expect(summarizeMeetings([], 'UTC', 2026)).toEqual({
      count: 0,
      totalMinutes: 0,
      averageMinutes: 0,
      perMonth: Array(12).fill(0),
      busiestWeekday: null,
      busiestHour: null,
      busiestDay: null,
      longest: null,
    });
  });

  it('names an untitled longest meeting', () => {
    expect(
      summarizeMeetings([meeting('2026-06-01T10:00:00Z', 30, ' ')], 'UTC', 2026).longest?.title,
    ).toBe('Untitled meeting');
  });
});

describe('people', () => {
  const self = { userId: USER, email: 'Me@Example.com', name: 'Sam Me' };
  const yearStart = new Date('2026-01-01T00:00:00Z');
  /** `count` distinct meetings `${prefix}1..n`, each `minutes` long. */
  const meetingsOf = (prefix: string, count: number, minutes = 30) =>
    Array.from({ length: count }, (_, index) => ({ meetingId: `${prefix}${index + 1}`, minutes }));
  const row = (overrides: Partial<PeopleRow>): PeopleRow => ({
    matchedUserId: null,
    email: null,
    displayName: null,
    firstSeen: new Date('2026-02-01T00:00:00Z'),
    yearMeetings: meetingsOf('m', 1),
    ...overrides,
  });

  it('keys by matched user, else email, else display name', () => {
    expect(participantKey({ matchedUserId: 'u1', email: 'a@x.com', displayName: 'A' })).toBe(
      'user:u1',
    );
    expect(participantKey({ matchedUserId: null, email: ' A@X.com ', displayName: 'A' })).toBe(
      'email:a@x.com',
    );
    expect(participantKey({ matchedUserId: null, email: '', displayName: ' Maya Ross ' })).toBe(
      'name:maya ross',
    );
    expect(participantKey({ matchedUserId: null, email: null, displayName: '  ' })).toBeNull();
  });

  it('recognises the user by matched id, by email, and by name when nothing else is known', () => {
    expect(isSelf({ matchedUserId: USER, email: null, displayName: 'x' }, self)).toBe(true);
    expect(isSelf({ matchedUserId: null, email: 'me@example.COM', displayName: 'x' }, self)).toBe(
      true,
    );
    expect(isSelf({ matchedUserId: null, email: null, displayName: 'sam me' }, self)).toBe(true);
    expect(
      isSelf({ matchedUserId: null, email: 'sam@other.com', displayName: 'Sam Me' }, self),
    ).toBe(false);
    expect(isSelf({ matchedUserId: 'u2', email: null, displayName: 'Maya' }, self)).toBe(false);
  });

  it('never lists the user, merges rows for one person, and ranks the top 5', () => {
    const people = summarizePeople(
      [
        row({ matchedUserId: USER, displayName: 'Sam Me', yearMeetings: meetingsOf('s', 40) }),
        row({
          email: 'me@example.com',
          displayName: 'Sam (laptop)',
          yearMeetings: meetingsOf('s', 40),
        }),
        row({ email: 'maya@x.com', displayName: 'Maya Ross', yearMeetings: meetingsOf('ma', 6) }),
        row({ email: 'MAYA@x.com', displayName: 'Maya R', yearMeetings: meetingsOf('mb', 2) }),
        row({ displayName: 'Lee', yearMeetings: meetingsOf('l', 5, 20) }),
        row({ displayName: 'Ana', yearMeetings: meetingsOf('a', 5, 40) }),
        row({ displayName: 'Bo', yearMeetings: meetingsOf('b', 3, 10) }),
        row({ displayName: 'Cy', yearMeetings: meetingsOf('c', 2, 15) }),
        row({ displayName: 'Di', yearMeetings: meetingsOf('d', 1) }),
      ],
      self,
      yearStart,
    );
    expect(people.top).toEqual([
      { name: 'Maya Ross', meetings: 8, minutes: 240 },
      { name: 'Ana', meetings: 5, minutes: 200 },
      { name: 'Lee', meetings: 5, minutes: 100 },
      { name: 'Bo', meetings: 3, minutes: 30 },
      { name: 'Cy', meetings: 2, minutes: 30 },
    ]);
    expect(people.distinct).toBe(6);
  });

  it('counts people first seen this year as new, and skips people only met before it', () => {
    const people = summarizePeople(
      [
        row({
          displayName: 'Old friend',
          firstSeen: new Date('2025-12-10T00:00:00Z'),
          yearMeetings: meetingsOf('o', 3),
        }),
        row({
          displayName: 'New face',
          firstSeen: new Date('2026-04-01T00:00:00Z'),
          yearMeetings: meetingsOf('n', 1),
        }),
        row({
          displayName: 'Only last year',
          firstSeen: new Date('2025-12-05T00:00:00Z'),
          yearMeetings: [],
        }),
      ],
      self,
      yearStart,
    );
    expect(people.distinct).toBe(2);
    expect(people.newThisYear).toBe(1);
    expect(people.top.map((person) => person.name)).toEqual(['Old friend', 'New face']);
  });

  it('folds email-only and browser name-only rows into the matched person, counting each meeting once', () => {
    const people = summarizePeople(
      [
        row({
          matchedUserId: 'u_alice',
          email: 'alice@x.com',
          displayName: 'Alice Chen',
          firstSeen: new Date('2025-12-15T00:00:00Z'),
          yearMeetings: [
            { meetingId: 'k1', minutes: 30 },
            { meetingId: 'k2', minutes: 60 },
          ],
        }),
        // Browser-observed: name only. k2 is the same meeting as above.
        row({
          displayName: 'alice chen',
          firstSeen: new Date('2026-03-01T00:00:00Z'),
          yearMeetings: [
            { meetingId: 'k2', minutes: 60 },
            { meetingId: 'k3', minutes: 45 },
          ],
        }),
        // Calendar row before her account was matched.
        row({
          email: 'ALICE@x.com',
          displayName: 'A. Chen',
          firstSeen: new Date('2026-05-01T00:00:00Z'),
          yearMeetings: [{ meetingId: 'k4', minutes: 15 }],
        }),
        row({ displayName: 'Bob', yearMeetings: [{ meetingId: 'k1', minutes: 30 }] }),
      ],
      self,
      yearStart,
    );
    expect(people.top).toEqual([
      { name: 'Alice Chen', meetings: 4, minutes: 150 },
      { name: 'Bob', meetings: 1, minutes: 30 },
    ]);
    expect(people.distinct).toBe(2);
    // Alice was first seen in 2025 through her matched row, so only Bob is new.
    expect(people.newThisYear).toBe(1);
  });

  it('folds a name-only row into an email-only person with that name, keeping their name', () => {
    const people = summarizePeople(
      [
        row({ email: 'lee@x.com', displayName: 'Lee Park', yearMeetings: meetingsOf('e', 1) }),
        // Seen by the browser in more meetings, lower-cased; the calendar name still wins.
        row({ displayName: 'lee park', yearMeetings: meetingsOf('b', 2) }),
      ],
      self,
      yearStart,
    );
    expect(people.distinct).toBe(1);
    expect(people.top).toEqual([{ name: 'Lee Park', meetings: 3, minutes: 90 }]);
  });

  it('keeps a name-only row separate when more than one person has that name', () => {
    const people = summarizePeople(
      [
        row({ matchedUserId: 'u3', displayName: 'Sam Lee', yearMeetings: meetingsOf('x', 2) }),
        row({ matchedUserId: 'u4', displayName: 'Sam Lee', yearMeetings: meetingsOf('y', 2) }),
        row({ displayName: 'sam lee', yearMeetings: meetingsOf('z', 1) }),
      ],
      self,
      yearStart,
    );
    expect(people.distinct).toBe(3);
  });
});

describe('talk', () => {
  const talk = (overrides: Partial<TalkRow>): TalkRow => ({
    createdBy: USER,
    mode: 'STANDARD',
    source: 'LEGACY',
    minutes: 30,
    totalChars: 1_000,
    userChars: 250,
    ...overrides,
  });

  it('maps share to a persona', () => {
    expect(personaFor(0.1)).toBe('listener');
    expect(personaFor(0.299)).toBe('listener');
    expect(personaFor(0.3)).toBe('collaborator');
    expect(personaFor(0.55)).toBe('collaborator');
    expect(personaFor(0.551)).toBe('driver');
  });

  it('measures only desktop STANDARD recordings the user made, with both sides and enough text', () => {
    expect(isTalkMeasurable(talk({}), USER)).toBe(true);
    expect(isTalkMeasurable(talk({ createdBy: 'someone_else' }), USER)).toBe(false);
    expect(isTalkMeasurable(talk({ mode: 'MEETING_ROOM' }), USER)).toBe(false);
    expect(isTalkMeasurable(talk({ source: 'RECALL_CANONICAL' }), USER)).toBe(false);
    expect(isTalkMeasurable(talk({ totalChars: 499, userChars: 100 }), USER)).toBe(false);
    expect(isTalkMeasurable(talk({ userChars: 0 }), USER)).toBe(false);
    expect(isTalkMeasurable(talk({ userChars: 1_000 }), USER)).toBe(false);
  });

  it('is null under 3 measurable meetings', () => {
    expect(summarizeTalk([talk({}), talk({}), talk({ mode: 'MEETING_ROOM' })], USER)).toBeNull();
    expect(summarizeTalk([], USER)).toBeNull();
  });

  it('weights share by characters and scales the average meeting length by it', () => {
    const result = summarizeTalk(
      [
        talk({ totalChars: 1_000, userChars: 200, minutes: 20 }),
        talk({ totalChars: 2_000, userChars: 400, minutes: 40 }),
        talk({ totalChars: 1_000, userChars: 200, minutes: 60 }),
        talk({ source: 'RECALL_CANONICAL', totalChars: 9_000, userChars: 9_000 }),
      ],
      USER,
    );
    expect(result).toEqual({
      share: 0.2,
      minutesPerMeeting: 8,
      persona: 'listener',
      meetingsMeasured: 3,
    });
  });
});

describe('actions', () => {
  const action = (overrides: Partial<ActionRow>): ActionRow => ({
    title: 'Send the deck',
    providerType: null,
    meetingSource: 'MANUAL',
    meetingStart: new Date('2026-10-01T10:00:00Z'),
    ...overrides,
  });

  it('uses the tracker, else the meeting platform, else collabute', () => {
    expect(actionSource(action({ providerType: 'LINEAR', meetingSource: 'ZOOM' }))).toBe('linear');
    expect(actionSource(action({ providerType: 'JIRA' }))).toBe('jira');
    expect(actionSource(action({ meetingSource: 'GOOGLE_MEET' }))).toBe('google_meet');
    expect(actionSource(action({ meetingSource: 'ZOOM' }))).toBe('zoom');
    expect(actionSource(action({ meetingSource: 'TEAMS' }))).toBe('teams');
    expect(actionSource(action({ meetingSource: 'MANUAL' }))).toBe('collabute');
    expect(actionSource(action({ meetingSource: null }))).toBe('collabute');
  });

  it('picks up to 5, one per source first, most recent first, with local dates', () => {
    const rows = [
      action({ title: 'A', meetingStart: new Date('2026-12-01T10:00:00Z') }),
      action({ title: 'B', meetingStart: new Date('2026-11-30T10:00:00Z') }),
      action({
        title: '  ',
        meetingStart: new Date('2026-11-29T10:00:00Z'),
        providerType: 'ASANA',
      }),
      action({ title: 'C', meetingStart: new Date('2026-11-28T10:00:00Z') }),
      action({
        title: 'D',
        meetingStart: new Date('2026-11-27T10:00:00Z'),
        providerType: 'LINEAR',
      }),
      action({ title: 'E', meetingStart: new Date('2026-11-26T10:00:00Z'), meetingSource: 'ZOOM' }),
      action({
        title: 'F',
        meetingStart: new Date('2026-11-25T10:00:00Z'),
        meetingSource: 'GOOGLE_MEET',
      }),
      action({
        title: 'G',
        meetingStart: new Date('2026-11-24T23:30:00Z'),
        meetingSource: 'GOOGLE_MEET',
      }),
    ];
    expect(pickActionExamples(rows, 'Asia/Tokyo')).toEqual([
      { title: 'A', date: '2026-12-01', source: 'collabute' },
      { title: 'B', date: '2026-11-30', source: 'collabute' },
      { title: 'D', date: '2026-11-27', source: 'linear' },
      { title: 'E', date: '2026-11-26', source: 'zoom' },
      { title: 'F', date: '2026-11-25', source: 'google_meet' },
    ]);
  });
});

describe('summarizeFlowApps', () => {
  it('is null under 200 words', () => {
    expect(
      summarizeFlowApps([{ app: 'Slack', category: 'chat', words: 199, firstDate: '2026-11-12' }]),
    ).toBeNull();
    expect(summarizeFlowApps([])).toBeNull();
  });

  it('ranks apps and categories by share of all words, skipping blank apps and the other category', () => {
    const result = summarizeFlowApps([
      { app: 'Slack', category: 'chat', words: 400, firstDate: '2026-11-13' },
      { app: 'Slack', category: 'other', words: 100, firstDate: '2026-11-12' },
      { app: 'Cursor', category: 'code', words: 300, firstDate: '2026-11-20' },
      { app: '', category: 'other', words: 200, firstDate: '2026-11-11' },
      { app: 'Mail', category: 'email', words: 0, firstDate: '2026-11-01' },
    ]);
    expect(result).toEqual({
      since: '2026-11-11',
      words: 1_000,
      apps: [
        { app: 'Slack', share: 0.5 },
        { app: 'Cursor', share: 0.3 },
      ],
      categories: [
        { category: 'chat', share: 0.4 },
        { category: 'code', share: 0.3 },
      ],
    });
  });
});

describe('controller input', () => {
  it('accepts only 2026', () => {
    expect(yearInReviewYearSchema.safeParse('2026').success).toBe(true);
    expect(yearInReviewYearSchema.safeParse('2025').success).toBe(false);
    expect(yearInReviewYearSchema.safeParse('2026.0').success).toBe(false);
  });

  it('ignores a tz that is not a single short string', () => {
    expect(yearInReviewTimezoneSchema.safeParse('Asia/Tokyo').success).toBe(true);
    expect(yearInReviewTimezoneSchema.safeParse(['Asia/Tokyo', 'UTC']).success).toBe(false);
    expect(yearInReviewTimezoneSchema.safeParse('x'.repeat(65)).success).toBe(false);
  });
});

describe('buildYearInReviewScope', () => {
  it('limits to the user own finished meetings in their orgs, under the canonical access rule', () => {
    const query = new PgDialect().sqlToQuery(buildYearInReviewScope(USER, ['org_a', 'org_b']));
    expect(query.sql).toContain('"meetings"."organization_id" in ($1, $2)');
    expect(query.sql).toContain('meeting_internal_shares'); // the canonical rule, once per org
    expect(query.sql).toContain('mp_self.matched_user_id');
    expect(query.sql).toContain('"meetings"."status" in (');
    expect(query.params).toEqual(
      expect.arrayContaining(['org_a', 'org_b', USER, 'COMPLETED', 120, 14_400]),
    );
    expect(query.params).not.toContain('PROCESSING');
  });
});
