import type {
  ProactiveCalendarAttendee,
  ProactiveCalendarEventContent,
  ProactiveCardPriority,
  ProactiveCardSourceType,
} from '../insight-engine.types';

export interface CalendarProactiveCandidate {
  id: string;
  kind: 'meeting_prep';
  title: string;
  body: string;
  priority: ProactiveCardPriority;
  confidence: number;
  sourceTypes: ProactiveCardSourceType[];
  sources: Array<{ type: string; id: string; title: string }>;
  richContent: { calendar: ProactiveCalendarEventContent };
  cta: {
    label: string;
    targetType: 'calendar';
    targetId: string;
    prompt: string;
  };
  clickTarget: {
    targetType: 'calendar';
    targetId: string;
    prompt: string;
  };
  score: number;
}

export interface CalendarEventBriefingInput {
  id: string;
  title: string;
  startTime: Date;
  endTime: Date;
  location?: string | null;
  meetingUrl?: string | null;
  attendees?: string[] | null;
  attendeeProfiles?:
    | Array<{
        email: string;
        displayName: string | null;
        avatarUrl: string | null;
      }>
    | null;
}

export function mergeCalendarAttendees(
  emails: string[] | null | undefined,
  profiles: CalendarEventBriefingInput['attendeeProfiles'],
): ProactiveCalendarAttendee[] {
  const profileByEmail = new Map(
    (profiles ?? []).map((profile) => [profile.email.trim().toLowerCase(), profile]),
  );
  const orderedEmails = [...new Set((emails ?? []).map((email) => email.trim()).filter(Boolean))];

  if (orderedEmails.length === 0) {
    return (profiles ?? []).map((profile) => ({
      email: profile.email,
      displayName: profile.displayName,
      avatarUrl: profile.avatarUrl,
    }));
  }

  return orderedEmails.map((email) => {
    const profile = profileByEmail.get(email.toLowerCase());
    return {
      email,
      displayName: profile?.displayName ?? null,
      avatarUrl: profile?.avatarUrl ?? null,
    };
  });
}

export function formatCalendarDayLabel(
  startTime: Date,
  timezone: string,
  referenceDate = new Date(),
): string {
  const eventDay = localDateKey(startTime, timezone);
  const today = localDateKey(referenceDate, timezone);
  if (eventDay === today) return 'Today';

  const tomorrow = localDateKey(
    new Date(referenceDate.getTime() + 24 * 60 * 60 * 1000),
    timezone,
  );
  if (eventDay === tomorrow) return 'Tomorrow';

  return new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  }).format(startTime);
}

export function formatCalendarTimeLabel(
  startTime: Date,
  timezone: string,
  referenceDate = new Date(),
): string {
  const dayLabel = formatCalendarDayLabel(startTime, timezone, referenceDate);
  const timeLabel = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hour: 'numeric',
    minute: '2-digit',
  }).format(startTime);
  return `${dayLabel} · ${timeLabel}`;
}

export function buildCalendarBriefingBody(
  timeLabel: string,
  location?: string | null,
  attendeeCount?: number,
): string {
  const parts = [timeLabel];
  if (location?.trim()) parts.push(location.trim());
  if (attendeeCount && attendeeCount > 0) {
    parts.push(`${attendeeCount} attendee${attendeeCount === 1 ? '' : 's'}`);
  }
  return parts.join(' · ');
}

export function buildCalendarRichContent(
  event: CalendarEventBriefingInput,
  timezone: string,
  referenceDate = new Date(),
): ProactiveCalendarEventContent {
  const attendees = mergeCalendarAttendees(event.attendees, event.attendeeProfiles);
  const timeLabel = formatCalendarTimeLabel(event.startTime, timezone, referenceDate);
  const dateLabel = formatCalendarDayLabel(event.startTime, timezone, referenceDate);

  return {
    eventId: event.id,
    title: event.title,
    startTime: event.startTime.toISOString(),
    endTime: event.endTime.toISOString(),
    location: event.location ?? null,
    meetingUrl: event.meetingUrl ?? null,
    attendees,
    attendeeCount: attendees.length,
    timeLabel,
    dateLabel,
  };
}

export function buildCalendarProactiveCandidate(
  event: CalendarEventBriefingInput,
  options: {
    timezone: string;
    index: number;
    referenceDate?: Date;
  },
): CalendarProactiveCandidate {
  const calendarRich = buildCalendarRichContent(
    event,
    options.timezone,
    options.referenceDate,
  );
  const attendeeCount = calendarRich.attendeeCount;
  const important = attendeeCount >= 3 || Boolean(event.meetingUrl);
  const body = buildCalendarBriefingBody(
    calendarRich.timeLabel,
    calendarRich.location,
    attendeeCount > 0 ? attendeeCount : undefined,
  );

  return {
    id: `calendar:${event.id}`,
    kind: 'meeting_prep',
    title: important ? `Prep for ${event.title}` : event.title,
    body,
    priority: options.index === 0 && important ? 'high' : 'normal',
    confidence: important ? 0.82 : 0.68,
    sourceTypes: ['calendar'],
    sources: [{ type: 'calendar', id: event.id, title: event.title }],
    richContent: { calendar: calendarRich },
    cta: {
      label: important ? 'Prep' : 'Open',
      targetType: 'calendar',
      targetId: event.id,
      prompt: `Help me prepare for the upcoming meeting "${event.title}".`,
    },
    clickTarget: {
      targetType: 'calendar',
      targetId: event.id,
      prompt: `Help me prepare for the upcoming meeting "${event.title}".`,
    },
    score: important ? 74 : 52,
  };
}

function localDateKey(date: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}
