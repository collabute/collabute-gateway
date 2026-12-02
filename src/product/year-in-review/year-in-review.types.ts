/**
 * Response contract for `GET /api/year-in-review/2026`. The desktop app builds against
 * exactly this shape: add fields, never rename or remove them.
 */

export type YearInReviewPersona = 'listener' | 'collaborator' | 'driver';

/**
 * Where an action item went or came from, as a short lowercase id the app maps to an icon:
 * - the task tracker it was proposed for: 'linear' | 'jira' | 'asana' | 'monday'
 *   (`proposal.providerType` lowercased, so a new provider shows up as its own id);
 * - else the meeting's platform: 'google_meet' | 'zoom' | 'teams';
 * - else 'collabute'.
 * Unknown ids should fall back to the Collabute icon.
 */
export type YearInReviewActionSource =
  | 'linear'
  | 'jira'
  | 'asana'
  | 'monday'
  | 'google_meet'
  | 'zoom'
  | 'teams'
  | 'collabute';

/** Only COMPLETED meetings that ran 2 minutes to 4 hours count, in every figure. */
export interface YearInReviewMeetings {
  count: number;
  totalMinutes: number;
  averageMinutes: number;
  /** 12 meeting counts, Jan..Dec, local time. */
  perMonth: number[];
  /** 0 = Sunday. */
  busiestWeekday: number | null;
  /** 0..23, local start hour. */
  busiestHour: number | null;
  /** `date` is YYYY-MM-DD, local. */
  busiestDay: { date: string; count: number } | null;
  /** The title is shown only to the user, never on a share image. */
  longest: { minutes: number; title: string; date: string } | null;
}

export interface YearInReviewPerson {
  name: string;
  meetings: number;
  minutes: number;
}

export interface YearInReviewPeople {
  /** Up to 5, never the user themself. */
  top: YearInReviewPerson[];
  /** Distinct other participants met in the year. */
  distinct: number;
  /** Of those, how many the user first met (in any of their meetings, ever) this year. */
  newThisYear: number;
}

/** Text-based: characters of transcript text, not segment times. */
export interface YearInReviewTalk {
  /** The user's share of transcript text in measured meetings, 0..1. */
  share: number;
  /** share × the measured meetings' average length. */
  minutesPerMeeting: number;
  persona: YearInReviewPersona;
  meetingsMeasured: number;
}

export interface YearInReviewActionExample {
  /** Shown only to the user, never on a share image. */
  title: string;
  /** YYYY-MM-DD, local date of the meeting. */
  date: string;
  /** A {@link YearInReviewActionSource}. */
  source: string;
}

export interface YearInReviewActions {
  count: number;
  /** Up to 5, most recent first, from varied sources when possible. */
  examples: YearInReviewActionExample[];
}

export interface YearInReviewFlowApps {
  /** First local_date with data, >= '2026-11-11'. */
  since: string;
  words: number;
  /** Top 5 by words; share 0..1 of all words. */
  apps: { app: string; share: number }[];
  /** Top 3, without 'other'; share 0..1 of all words. */
  categories: { category: string; share: number }[];
}

export interface YearInReview2026 {
  year: 2026;
  /** The zone actually used: user.timezone, else a valid `?tz`, else 'UTC'. */
  timezone: string;
  /** ISO timestamp. */
  generatedAt: string;
  meetings: YearInReviewMeetings;
  people: YearInReviewPeople;
  /** null when fewer than 3 meetings have the user's speech identifiable with confidence. */
  talk: YearInReviewTalk | null;
  actions: YearInReviewActions;
  /** null under 200 Flow words since 2026-11-11. */
  flowApps: YearInReviewFlowApps | null;
}
