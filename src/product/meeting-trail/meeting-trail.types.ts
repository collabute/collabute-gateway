/**
 * The meeting trail: what happened because of a meeting.
 *
 * A meeting has threads. Each thread starts at one moment (a decision from the
 * memory graph, a follow-up, or a detected action) and lists what came of it:
 * tickets, messages, schedules, coding agent runs and pull requests.
 * Things sent about the meeting as a whole (a recap to Slack) are listed
 * separately as meeting steps.
 *
 * Mirrored in collabute-desktop src/shared/types (MeetingTrail*).
 */

export type MeetingTrailOriginKind = 'decision' | 'follow_up' | 'action';

export interface MeetingTrailOrigin {
  kind: MeetingTrailOriginKind;
  /** Decision, suggestion or detected action id. */
  sourceId: string;
  title: string;
  quote: string | null;
  speaker: string | null;
  segmentId: string | null;
  /** Seconds from the start of the meeting. */
  startTime: number | null;
}

export type MeetingTrailTicketProvider = 'LINEAR' | 'JIRA' | 'ASANA' | 'MONDAY' | 'COLLABUTE';

export interface MeetingTrailTicketStep {
  type: 'ticket';
  at: string;
  /** external_tasks.id; opens task detail in the app. */
  taskId: string;
  provider: MeetingTrailTicketProvider;
  key: string;
  title: string;
  url: string | null;
  status: string;
  assignee: string | null;
}

/** Where something about the meeting was sent. */
export type MeetingTrailMessageChannel = 'slack' | 'teams' | 'email' | 'link';

export interface MeetingTrailMessageStep {
  type: 'message';
  at: string;
  channel: MeetingTrailMessageChannel;
  /** "#launch", "Sara Chen", "dana@acme.com", "Private link". */
  target: string;
  url: string | null;
}

export interface MeetingTrailScheduleStep {
  type: 'schedule';
  at: string;
  scheduleId: string;
  name: string;
}

export interface MeetingTrailAgentRunStep {
  type: 'agent_run';
  at: string;
  runId: string;
  taskId: string;
  provider: string;
  /** Review status: queued, running, in_review, delivered, failed… */
  status: string;
  branch: string | null;
  agentUrl: string | null;
  repoFullName: string;
}

export interface MeetingTrailPullRequestStep {
  type: 'pull_request';
  at: string;
  runId: string;
  number: number | null;
  url: string;
  state: 'open' | 'closed' | 'merged';
  mergedAt: string | null;
  additions: number | null;
  deletions: number | null;
  changedFiles: number | null;
}

export type MeetingTrailStep =
  | MeetingTrailTicketStep
  | MeetingTrailMessageStep
  | MeetingTrailScheduleStep
  | MeetingTrailAgentRunStep
  | MeetingTrailPullRequestStep;

export interface MeetingTrailThread {
  /** The origin's source id. */
  id: string;
  origin: MeetingTrailOrigin;
  /** In the order things happened downstream: ticket, messages, run, PR. */
  steps: MeetingTrailStep[];
}

export interface MeetingTrailResponse {
  meetingId: string;
  /** Furthest along first (a merged PR beats an open ticket). */
  threads: MeetingTrailThread[];
  /** Sent about the meeting as a whole, oldest first. */
  meetingSteps: Array<MeetingTrailMessageStep | MeetingTrailScheduleStep>;
  /** False when the memory graph was unreachable, so decisions may be missing. */
  decisionsAvailable: boolean;
  generatedAt: string;
}
