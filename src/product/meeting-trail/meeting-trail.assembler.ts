import type {
  MeetingTrailAgentRunStep,
  MeetingTrailMessageChannel,
  MeetingTrailMessageStep,
  MeetingTrailOrigin,
  MeetingTrailOriginKind,
  MeetingTrailPullRequestStep,
  MeetingTrailResponse,
  MeetingTrailScheduleStep,
  MeetingTrailStep,
  MeetingTrailThread,
  MeetingTrailTicketProvider,
} from './meeting-trail.types';

/**
 * A follow-up or action said within this many seconds of a decision is the
 * same moment, and joins the decision's thread.
 */
export const SAME_MOMENT_SECONDS = 30;

export interface TrailDecisionInput {
  id: string;
  title: string;
  quote: string | null;
  segmentId: string | null;
  startTime: number | null;
}

export interface TrailSuggestionInput {
  id: string;
  title: string;
  quote: string | null;
  segmentId: string | null;
  startTime: number | null;
}

export interface TrailActionInput {
  id: string;
  kind: string;
  title: string;
  quote: string | null;
  segmentId: string | null;
  startTime: number | null;
  executedAt: Date | null;
  result: {
    channel?: 'slack' | 'teams' | null;
    messageUrl?: string | null;
    scheduleId?: string | null;
    target?: string | null;
  } | null;
}

export interface TrailTicketInput {
  id: string;
  externalId: string;
  key: string;
  title: string;
  url: string | null;
  provider: MeetingTrailTicketProvider;
  status: string;
  assignee: string | null;
  createdAt: Date;
  sourceSuggestionId: string | null;
  sourceActionId: string | null;
  sourceSegmentId: string | null;
  sourceStartTime: number | null;
}

export interface TrailRunInput {
  id: string;
  /** external_tasks.id, external id or key, depending on who launched it. */
  taskRef: string;
  provider: string;
  status: string;
  branch: string | null;
  agentUrl: string | null;
  repoFullName: string;
  createdAt: Date;
  prUrl: string | null;
  prNumber: number | null;
  prState: 'open' | 'closed' | 'merged' | null;
  prMergedAt: Date | null;
  prAdditions: number | null;
  prDeletions: number | null;
  prChangedFiles: number | null;
}

export interface TrailMessageInput {
  channel: MeetingTrailMessageChannel;
  target: string;
  url: string | null;
  at: Date;
}

export interface TrailScheduleInput {
  id: string;
  name: string;
  createdAt: Date;
}

export interface MeetingTrailInputs {
  meetingId: string;
  decisions: TrailDecisionInput[];
  decisionsAvailable: boolean;
  suggestions: TrailSuggestionInput[];
  actions: TrailActionInput[];
  tickets: TrailTicketInput[];
  runs: TrailRunInput[];
  /** Sent about the meeting as a whole (proactive follow-ups, Share to…). */
  meetingMessages: TrailMessageInput[];
  /** Schedules created from the meeting. */
  schedules: TrailScheduleInput[];
  /** Speaker name per transcript segment id. */
  speakers: ReadonlyMap<string, string>;
  now: Date;
}

interface Moment {
  segmentId: string | null;
  startTime: number | null;
}

interface ThreadDraft {
  origin: MeetingTrailOrigin;
  steps: MeetingTrailStep[];
}

const STEP_ORDER: Record<MeetingTrailStep['type'], number> = {
  ticket: 0,
  message: 1,
  schedule: 1,
  agent_run: 2,
  pull_request: 3,
};

export function assembleMeetingTrail(input: MeetingTrailInputs): MeetingTrailResponse {
  const threads = new Map<string, ThreadDraft>();
  /** Suggestion or action id → the thread it belongs to. */
  const threadOf = new Map<string, string>();

  const decisionFor = (moment: Moment) => nearestDecision(input.decisions, moment);
  const ensureThread = (
    kind: MeetingTrailOriginKind,
    source: { id: string; title: string; quote: string | null } & Moment,
  ): string => {
    if (!threads.has(source.id)) {
      threads.set(source.id, {
        origin: {
          kind,
          sourceId: source.id,
          title: source.title,
          quote: source.quote,
          speaker: source.segmentId ? (input.speakers.get(source.segmentId) ?? null) : null,
          segmentId: source.segmentId,
          startTime: source.startTime,
        },
        steps: [],
      });
    }
    return source.id;
  };

  // Decisions are the strongest origin; follow-ups and actions said at the
  // same moment join them.
  for (const decision of input.decisions) ensureThread('decision', decision);

  const placeOrigin = (
    kind: MeetingTrailOriginKind,
    source: { id: string; title: string; quote: string | null } & Moment,
  ): string => {
    const decision = decisionFor(source);
    const threadId = decision ? decision.id : ensureThread(kind, source);
    threadOf.set(source.id, threadId);
    return threadId;
  };

  for (const suggestion of input.suggestions) placeOrigin('follow_up', suggestion);
  for (const action of input.actions) placeOrigin('action', action);

  // Tickets go to the thread of what created them.
  const ticketThread = new Map<string, string>();
  for (const ticket of input.tickets) {
    const threadId =
      (ticket.sourceSuggestionId && threadOf.get(ticket.sourceSuggestionId)) ||
      (ticket.sourceActionId && threadOf.get(ticket.sourceActionId)) ||
      placeOrigin('follow_up', {
        // The follow-up row is gone; keep the ticket on the trail anyway.
        id: ticket.sourceSuggestionId ?? ticket.sourceActionId ?? `ticket:${ticket.id}`,
        title: ticket.title,
        quote: null,
        segmentId: ticket.sourceSegmentId,
        startTime: ticket.sourceStartTime,
      });
    ticketThread.set(ticket.id, threadId);
    threads.get(threadId)?.steps.push(ticketStep(ticket));
  }

  // Runs follow their ticket.
  const ticketByRef = indexTicketsByRef(input.tickets);
  for (const run of input.runs) {
    const ticket = ticketByRef.get(run.taskRef);
    const threadId = ticket ? ticketThread.get(ticket.id) : undefined;
    const draft = threadId ? threads.get(threadId) : undefined;
    if (!ticket || !draft) continue;
    draft.steps.push(agentRunStep(run, ticket.id));
    const pr = pullRequestStep(run);
    if (pr) draft.steps.push(pr);
  }

  // What dispatching an action produced (a message, a schedule).
  const scheduleIdsOnThreads = new Set<string>();
  const scheduleById = new Map(input.schedules.map((schedule) => [schedule.id, schedule]));
  for (const action of input.actions) {
    const draft = threads.get(threadOf.get(action.id) ?? '');
    if (!draft || !action.result) continue;
    const at = (action.executedAt ?? input.now).toISOString();
    if (action.result.messageUrl || action.result.channel) {
      draft.steps.push({
        type: 'message',
        at,
        channel: action.result.channel ?? 'slack',
        target: action.result.target ?? action.title,
        url: action.result.messageUrl ?? null,
      });
    }
    const schedule = action.result.scheduleId
      ? scheduleById.get(action.result.scheduleId)
      : undefined;
    if (schedule) {
      scheduleIdsOnThreads.add(schedule.id);
      draft.steps.push(scheduleStep(schedule));
    }
  }

  const ordered = [...threads.entries()]
    .map(
      ([id, draft]): MeetingTrailThread => ({
        id,
        origin: draft.origin,
        steps: [...draft.steps].sort(compareSteps),
      }),
    )
    .filter((thread) => thread.steps.length > 0)
    .sort(compareThreads);

  const meetingSteps: MeetingTrailResponse['meetingSteps'] = [
    ...input.meetingMessages.map(
      (message): MeetingTrailMessageStep => ({
        type: 'message',
        at: message.at.toISOString(),
        channel: message.channel,
        target: message.target,
        url: message.url,
      }),
    ),
    ...input.schedules
      .filter((schedule) => !scheduleIdsOnThreads.has(schedule.id))
      .map(scheduleStep),
  ].sort((a, b) => a.at.localeCompare(b.at));

  return {
    meetingId: input.meetingId,
    threads: ordered,
    meetingSteps,
    decisionsAvailable: input.decisionsAvailable,
    generatedAt: input.now.toISOString(),
  };
}

/** The decision said at the same moment, nearest first. */
export function nearestDecision(
  decisions: TrailDecisionInput[],
  moment: Moment,
): TrailDecisionInput | null {
  if (moment.segmentId) {
    const sameSegment = decisions.find((decision) => decision.segmentId === moment.segmentId);
    if (sameSegment) return sameSegment;
  }
  if (moment.startTime === null) return null;

  let best: TrailDecisionInput | null = null;
  let bestGap = Infinity;
  for (const decision of decisions) {
    if (decision.startTime === null) continue;
    const gap = Math.abs(decision.startTime - moment.startTime);
    if (gap <= SAME_MOMENT_SECONDS && gap < bestGap) {
      best = decision;
      bestGap = gap;
    }
  }
  return best;
}

/** How far a thread got: a merged PR is the end of the line. */
export function threadProgress(thread: Pick<MeetingTrailThread, 'steps'>): number {
  let progress = 0;
  for (const step of thread.steps) {
    const value =
      step.type === 'pull_request'
        ? step.state === 'merged'
          ? 5
          : step.state === 'open'
            ? 4
            : 3
        : step.type === 'agent_run'
          ? 3
          : step.type === 'ticket'
            ? 2
            : 1;
    progress = Math.max(progress, value);
  }
  return progress;
}

function compareThreads(a: MeetingTrailThread, b: MeetingTrailThread): number {
  const progress = threadProgress(b) - threadProgress(a);
  if (progress !== 0) return progress;
  return latestStepAt(b).localeCompare(latestStepAt(a));
}

function latestStepAt(thread: MeetingTrailThread): string {
  return thread.steps.reduce((latest, step) => (step.at > latest ? step.at : latest), '');
}

function compareSteps(a: MeetingTrailStep, b: MeetingTrailStep): number {
  const order = STEP_ORDER[a.type] - STEP_ORDER[b.type];
  return order !== 0 ? order : a.at.localeCompare(b.at);
}

function indexTicketsByRef(tickets: TrailTicketInput[]): Map<string, TrailTicketInput> {
  const byRef = new Map<string, TrailTicketInput>();
  for (const ticket of tickets) {
    for (const ref of [ticket.id, ticket.externalId, ticket.key]) {
      if (ref && !byRef.has(ref)) byRef.set(ref, ticket);
    }
  }
  return byRef;
}

function ticketStep(ticket: TrailTicketInput): MeetingTrailStep {
  return {
    type: 'ticket',
    at: ticket.createdAt.toISOString(),
    taskId: ticket.id,
    provider: ticket.provider,
    key: ticket.key,
    title: ticket.title,
    url: ticket.url,
    status: ticket.status,
    assignee: ticket.assignee,
  };
}

function agentRunStep(run: TrailRunInput, taskId: string): MeetingTrailAgentRunStep {
  return {
    type: 'agent_run',
    at: run.createdAt.toISOString(),
    runId: run.id,
    taskId,
    provider: run.provider,
    status: run.status,
    branch: run.branch,
    agentUrl: run.agentUrl,
    repoFullName: run.repoFullName,
  };
}

function pullRequestStep(run: TrailRunInput): MeetingTrailPullRequestStep | null {
  if (!run.prUrl) return null;
  const state = run.prState ?? 'open';
  return {
    type: 'pull_request',
    at: (run.prMergedAt ?? run.createdAt).toISOString(),
    runId: run.id,
    number: run.prNumber,
    url: run.prUrl,
    state,
    mergedAt: run.prMergedAt ? run.prMergedAt.toISOString() : null,
    additions: run.prAdditions,
    deletions: run.prDeletions,
    changedFiles: run.prChangedFiles,
  };
}

function scheduleStep(schedule: TrailScheduleInput): MeetingTrailScheduleStep {
  return {
    type: 'schedule',
    at: schedule.createdAt.toISOString(),
    scheduleId: schedule.id,
    name: schedule.name,
  };
}
