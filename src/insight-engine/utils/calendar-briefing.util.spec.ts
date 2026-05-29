import { describe, expect, it } from 'bun:test';
import {
  buildCalendarBriefingBody,
  buildCalendarProactiveCandidate,
  buildCalendarRichContent,
  formatCalendarDayLabel,
  formatCalendarTimeLabel,
  mergeCalendarAttendees,
} from './calendar-briefing.util';

describe('calendar briefing utils', () => {
  const timezone = 'America/New_York';
  const referenceDate = new Date('2026-05-29T14:00:00.000Z');

  it('merges attendee emails with enriched profiles', () => {
    const attendees = mergeCalendarAttendees(
      ['alice@acme.com', 'bob@acme.com'],
      [
        {
          email: 'alice@acme.com',
          displayName: 'Alice Chen',
          avatarUrl: 'https://cdn.example/a.png',
        },
        {
          email: 'bob@acme.com',
          displayName: 'Bob Smith',
          avatarUrl: null,
        },
      ],
    );

    expect(attendees).toEqual([
      {
        email: 'alice@acme.com',
        displayName: 'Alice Chen',
        avatarUrl: 'https://cdn.example/a.png',
      },
      {
        email: 'bob@acme.com',
        displayName: 'Bob Smith',
        avatarUrl: null,
      },
    ]);
  });

  it('falls back to attendee profiles when email list is empty', () => {
    expect(
      mergeCalendarAttendees([], [
        {
          email: 'solo@acme.com',
          displayName: 'Solo User',
          avatarUrl: null,
        },
      ]),
    ).toEqual([
      {
        email: 'solo@acme.com',
        displayName: 'Solo User',
        avatarUrl: null,
      },
    ]);
  });

  it('formats today and tomorrow labels in the user timezone', () => {
    const todayStart = new Date('2026-05-29T15:00:00.000Z');
    const tomorrowStart = new Date('2026-05-30T15:00:00.000Z');

    expect(formatCalendarDayLabel(todayStart, timezone, referenceDate)).toBe('Today');
    expect(formatCalendarDayLabel(tomorrowStart, timezone, referenceDate)).toBe('Tomorrow');
    expect(formatCalendarTimeLabel(todayStart, timezone, referenceDate)).toMatch(/^Today · /);
  });

  it('builds bento-friendly body with time, location, and attendee count', () => {
    expect(buildCalendarBriefingBody('Today · 3:00 PM', 'Conference Room B', 4)).toBe(
      'Today · 3:00 PM · Conference Room B · 4 attendees',
    );
  });

  it('builds structured calendar rich content for proactive cards', () => {
    const rich = buildCalendarRichContent(
      {
        id: 'evt_1',
        title: 'Product Review',
        startTime: new Date('2026-05-29T15:00:00.000Z'),
        endTime: new Date('2026-05-29T16:00:00.000Z'),
        location: 'Zoom',
        meetingUrl: 'https://meet.example/zoom',
        attendees: ['alice@acme.com'],
        attendeeProfiles: [
          {
            email: 'alice@acme.com',
            displayName: 'Alice Chen',
            avatarUrl: null,
          },
        ],
      },
      timezone,
      referenceDate,
    );

    expect(rich.eventId).toBe('evt_1');
    expect(rich.title).toBe('Product Review');
    expect(rich.location).toBe('Zoom');
    expect(rich.attendeeCount).toBe(1);
    expect(rich.attendees[0]?.displayName).toBe('Alice Chen');
    expect(rich.timeLabel).toMatch(/^Today · /);
    expect(rich.dateLabel).toBe('Today');
  });

  it('builds proactive calendar candidate with attendee-rich content', () => {
    const candidate = buildCalendarProactiveCandidate(
      {
        id: 'evt_2',
        title: 'Leadership Sync',
        startTime: new Date('2026-05-29T16:00:00.000Z'),
        endTime: new Date('2026-05-29T17:00:00.000Z'),
        location: 'Boardroom',
        meetingUrl: 'https://meet.example/leadership',
        attendees: ['a@acme.com', 'b@acme.com', 'c@acme.com'],
        attendeeProfiles: [
          { email: 'a@acme.com', displayName: 'A', avatarUrl: null },
          { email: 'b@acme.com', displayName: 'B', avatarUrl: null },
          { email: 'c@acme.com', displayName: 'C', avatarUrl: null },
        ],
      },
      { timezone, index: 0, referenceDate },
    );

    expect(candidate.richContent.calendar.attendeeCount).toBe(3);
    expect(candidate.richContent.calendar.attendees).toHaveLength(3);
    expect(candidate.title).toBe('Prep for Leadership Sync');
    expect(candidate.priority).toBe('high');
    expect(candidate.body).toContain('3 attendees');
    expect(candidate.cta.targetType).toBe('calendar');
  });
});
