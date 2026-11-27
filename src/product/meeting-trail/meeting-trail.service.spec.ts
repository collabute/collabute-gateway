import { ForbiddenException, NotFoundException } from '@nestjs/common';
import {
  externalTasks,
  implementationRuns,
  meetingShareEvents,
  meetings,
  slackSuggestions,
  transcriptionSegments,
  type ImplementationRun,
} from '@/database/schema';
import { contextDecisions } from '@/database/schema/context-memory';
import type { RequestUser } from '@/identity/session/types';
import { MeetingTrailService } from './meeting-trail.service';
import { meetingShareLinksReadModel } from './meeting-share-links.read-model';
import { taskSuggestionsReadModel } from './task-suggestions.read-model';

const user = { id: 'user_1' } as RequestUser;
const request = { meetingId: 'meeting_1', organizationId: 'org_1', user };
const at = (time: string) => new Date(`2026-10-07T${time}Z`);

/** A query builder that answers every chained call with the rows for its table. */
function fakeDrizzle(rowsByTable: Map<unknown, unknown[] | Error>, inserted: unknown[] = []) {
  const query = (table: unknown) => {
    const builder: Record<string, unknown> = {};
    for (const method of ['where', 'limit', 'orderBy', 'innerJoin']) {
      builder[method] = () => builder;
    }
    builder.then = (resolve: (rows: unknown[]) => unknown, reject: (e: unknown) => unknown) => {
      const rows = rowsByTable.get(table) ?? [];
      return (rows instanceof Error ? Promise.reject(rows) : Promise.resolve(rows)).then(
        resolve,
        reject,
      );
    };
    return builder;
  };
  return {
    db: {
      select: () => ({ from: query }),
      insert: () => ({ values: async (values: unknown) => void inserted.push(values) }),
    },
  };
}

const ticketRow = {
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
  sourceSegmentId: 'seg_10',
  sourceStartTime: 1722,
};

const runRow = {
  id: 'run_1',
  organizationId: 'org_1',
  taskId: 'COL-184',
  provider: 'cursor',
  status: 'delivered',
  branch: 'cursor/redirect',
  agentUrl: null,
  repoFullName: 'acme/web',
  createdAt: at('09:40:00'),
  prUrl: 'https://github.com/acme/web/pull/212',
  prNumber: 212,
  prState: 'open',
  prMergedAt: null,
  prAdditions: 38,
  prDeletions: 12,
  prChangedFiles: 4,
  prCheckedAt: null,
} as unknown as ImplementationRun;

function service(options: {
  accessible?: boolean | null;
  decisions?: Record<string, unknown>[] | Error;
  refreshRuns?: (runs: ImplementationRun[]) => Promise<ImplementationRun[]>;
  inserted?: unknown[];
}) {
  const rows = new Map<unknown, unknown[] | Error>([
    [contextDecisions, options.decisions ?? []],
    [
      meetings,
      options.accessible == null ? [] : [{ id: 'meeting_1', accessible: options.accessible }],
    ],
    [
      taskSuggestionsReadModel,
      [
        {
          id: 'sug_1',
          title: 'Fix the post-login redirect',
          quote: 'Sara, can you own it?',
          segmentId: 'seg_10',
          startTime: 1722,
        },
      ],
    ],
    [externalTasks, [ticketRow]],
    [implementationRuns, [runRow]],
    [
      slackSuggestions,
      [
        {
          recipientName: 'launch',
          recipientType: 'channel',
          metadata: { originChannelId: 'C42', originMessageTs: '1696512345.123456' },
          createdAt: at('09:31:00'),
          actedAt: at('09:32:00'),
        },
      ],
    ],
    [transcriptionSegments, [{ id: 'seg_9', name: 'Behrooz Evans' }]],
    [
      meetingShareEvents,
      [{ channel: 'email', targetLabel: 'dana@acme.com', url: null, createdAt: at('09:40:00') }],
    ],
    [meetingShareLinksReadModel, [{ accessMode: 'private', createdAt: at('09:45:00') }]],
  ]);

  const pullRequests = {
    refreshRuns: options.refreshRuns ?? (async (runs) => runs),
  };

  return new MeetingTrailService(
    fakeDrizzle(rows, options.inserted) as never,
    pullRequests as never,
  );
}

describe('MeetingTrailService', () => {
  it('404s for a meeting outside the organization', async () => {
    await expect(service({ accessible: null }).getTrail(request)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('403s when the meeting is not shared with the user', async () => {
    await expect(service({ accessible: false }).getTrail(request)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('joins a follow-up to the decision said with it, and lists meeting messages', async () => {
    const trail = await service({
      accessible: true,
      decisions: [
        {
          id: 'dec_1',
          title: 'Signed-in users skip the login screen',
          sourceQuote: 'Signed-in users skip the login screen.',
          sourceSegmentId: 'seg_9',
          sourceStartTime: 1711,
        },
      ],
    }).getTrail(request);

    expect(trail.decisionsAvailable).toBe(true);
    expect(trail.threads).toHaveLength(1);
    expect(trail.threads[0].origin).toMatchObject({
      kind: 'decision',
      sourceId: 'dec_1',
      speaker: 'Behrooz Evans',
    });
    expect(trail.threads[0].steps.map((step) => step.type)).toEqual([
      'ticket',
      'agent_run',
      'pull_request',
    ]);
    expect(trail.meetingSteps).toEqual([
      {
        type: 'message',
        at: '2026-10-07T09:32:00.000Z',
        channel: 'slack',
        target: '#launch',
        url: 'https://slack.com/archives/C42/p1696512345123456',
      },
      {
        type: 'message',
        at: '2026-10-07T09:40:00.000Z',
        channel: 'email',
        target: 'dana@acme.com',
        url: null,
      },
      // A share link counts as a copied link; its token is never read.
      {
        type: 'message',
        at: '2026-10-07T09:45:00.000Z',
        channel: 'link',
        target: 'Private link',
        url: null,
      },
    ]);
  });

  it('still loads when the decisions read fails, and says so', async () => {
    const trail = await service({
      accessible: true,
      decisions: new Error('connection refused'),
    }).getTrail(request);

    expect(trail.decisionsAvailable).toBe(false);
    expect(trail.threads.map((thread) => thread.origin.kind)).toEqual(['follow_up']);
  });

  it('uses the fresh pull request from GitHub when it answers in time', async () => {
    const trail = await service({
      accessible: true,
      refreshRuns: async (runs) =>
        runs.map((run) => ({ ...run, prState: 'merged' as const, prMergedAt: at('09:56:00') })),
    }).getTrail(request);

    expect(trail.threads[0].steps.at(-1)).toMatchObject({ type: 'pull_request', state: 'merged' });
  });

  it('falls back to the stored pull request when GitHub is slow', async () => {
    const slow = service({
      accessible: true,
      refreshRuns: (runs) =>
        new Promise((resolve) =>
          setTimeout(
            () => resolve(runs.map((run) => ({ ...run, prState: 'merged' as const }))),
            200,
          ),
        ),
    });
    slow.refreshBudgetMs = 10;

    const trail = await slow.getTrail(request);
    expect(trail.threads[0].steps.at(-1)).toMatchObject({ type: 'pull_request', state: 'open' });
  });

  it('records a Gmail draft opened from the app', async () => {
    const inserted: unknown[] = [];
    await service({ accessible: true, inserted }).recordShareEvent({
      ...request,
      channel: 'email',
      target: '  dana@acme.com ',
    });
    expect(inserted).toEqual([
      [
        {
          meetingId: 'meeting_1',
          organizationId: 'org_1',
          sharedByUserId: 'user_1',
          channel: 'email',
          targetLabel: 'dana@acme.com',
          externalRef: null,
        },
      ],
    ]);
  });

  it('records one email share per recipient of a sent recap', async () => {
    const inserted: unknown[] = [];
    await service({ accessible: true, inserted }).insertEmailShares({
      meetingId: 'meeting_1',
      organizationId: 'org_1',
      userId: 'user_1',
      recipients: [
        { address: 'dana@acme.com', externalRef: 'ses_1' },
        { address: 'sam@acme.com', externalRef: 'ses_2' },
      ],
    });
    expect(inserted).toEqual([
      [
        expect.objectContaining({
          targetLabel: 'dana@acme.com',
          channel: 'email',
          externalRef: 'ses_1',
        }),
        expect.objectContaining({
          targetLabel: 'sam@acme.com',
          channel: 'email',
          externalRef: 'ses_2',
        }),
      ],
    ]);
  });

  it('will not record a share on a meeting the user cannot see', async () => {
    const inserted: unknown[] = [];
    await expect(
      service({ accessible: false, inserted }).recordShareEvent({
        ...request,
        channel: 'email',
        target: 'dana@acme.com',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(inserted).toEqual([]);
  });
});
