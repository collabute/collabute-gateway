import type { DrizzleService } from '@/database/drizzle.service';
import { emailEvents, emailMessageBodies, emailMessages } from '@/database/schema';
import { EmailAnalyticsService } from './email-analytics.service';
import { parseSesEvent } from './ses-event';

type Call = { op: string; table: unknown; values?: unknown; set?: unknown };

/** A drizzle stand-in: each select/insert/update/delete resolves to the next queued result. */
function fakeDb(queued: Record<'select' | 'insert' | 'update' | 'delete', unknown[][]>) {
  const calls: Call[] = [];
  const chain = (op: keyof typeof queued, table: unknown) => {
    const call: Call = { op, table };
    calls.push(call);
    const builder: Record<string, unknown> = {};
    for (const method of ['from', 'where', 'limit', 'for', 'orderBy', 'onConflictDoNothing', 'returning']) {
      builder[method] = (arg?: unknown) => {
        if (method === 'from') call.table = arg;
        return builder;
      };
    }
    builder.values = (values: unknown) => ((call.values = values), builder);
    builder.set = (set: unknown) => ((call.set = set), builder);
    builder.then = (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) =>
      Promise.resolve(queued[op].shift() ?? []).then(resolve, reject);
    return builder;
  };
  const tx = {
    select: () => chain('select', undefined),
    insert: (table: unknown) => chain('insert', table),
    update: (table: unknown) => chain('update', table),
    delete: (table: unknown) => chain('delete', table),
  };
  const db = { ...tx, transaction: (fn: (t: typeof tx) => unknown) => fn(tx) };
  return { drizzle: { db } as unknown as DrizzleService, calls };
}

const delivery = parseSesEvent(
  JSON.stringify({
    eventType: 'Delivery',
    mail: { timestamp: '2026-11-17T10:00:00.000Z', messageId: 'ses-1', destination: ['ada@example.com'] },
    delivery: { timestamp: '2026-11-17T10:00:02.000Z', recipients: ['ada@example.com'] },
  }),
)!;

describe('EmailAnalyticsService.ingest', () => {
  it('stores the event on its message and rolls the message up from all of its events', async () => {
    const { drizzle, calls } = fakeDb({
      select: [
        [{ id: 'msg_1' }],
        [
          { type: 'send', occurredAt: new Date('2026-11-17T10:00:00.000Z'), details: {} },
          { type: 'delivery', occurredAt: new Date('2026-11-17T10:00:02.000Z'), details: {} },
        ],
      ],
      insert: [[{ id: 'evt_1' }]],
      update: [[]],
      delete: [],
    });

    await expect(new EmailAnalyticsService(drizzle).ingest(delivery)).resolves.toBe('stored');

    const insert = calls.find((call) => call.op === 'insert');
    expect(insert).toMatchObject({
      table: emailEvents,
      values: expect.objectContaining({ messageId: 'msg_1', type: 'delivery', dedupeKey: delivery.dedupeKey }),
    });
    const update = calls.find((call) => call.op === 'update');
    expect(update).toMatchObject({
      table: emailMessages,
      set: expect.objectContaining({ status: 'delivered', deliveredAt: new Date('2026-11-17T10:00:02.000Z') }),
    });
  });

  it('is idempotent: a redelivered event changes nothing', async () => {
    const { drizzle, calls } = fakeDb({ select: [[{ id: 'msg_1' }]], insert: [[]], update: [], delete: [] });

    await expect(new EmailAnalyticsService(drizzle).ingest(delivery)).resolves.toBe('duplicate');
    expect(calls.some((call) => call.op === 'update')).toBe(false);
  });

  it('keeps an event for an unknown message without a message id', async () => {
    const { drizzle, calls } = fakeDb({ select: [[]], insert: [[{ id: 'evt_1' }]], update: [], delete: [] });

    await expect(new EmailAnalyticsService(drizzle).ingest(delivery)).resolves.toBe('stored');
    expect(calls.find((call) => call.op === 'insert')?.values).toMatchObject({ messageId: null });
    expect(calls.some((call) => call.op === 'update')).toBe(false);
  });
});

describe('EmailAnalyticsService.recordSent', () => {
  const sentAt = new Date('2026-11-17T10:00:00.000Z');

  it('records the message, its HTML for 30 days, and adopts events that arrived first', async () => {
    const { drizzle, calls } = fakeDb({
      select: [[{ type: 'send', occurredAt: sentAt, details: {} }]],
      insert: [[{ id: 'msg_1' }], []],
      update: [[{ id: 'evt_1' }], []],
      delete: [],
    });

    await new EmailAnalyticsService(drizzle).recordSent({
      sesMessageId: 'ses-1',
      template: 'smoke-test',
      subject: 'Hi',
      from: 'Collabute <team@collabute.ai>',
      to: ['Ada <Ada@Example.com>'],
      bcc: ['Team@Collabute.com'],
      userId: 'user_1',
      tags: { source: 'test' },
      html: '<p>Hi</p>',
      sentAt,
    });

    const [message, body] = calls.filter((call) => call.op === 'insert');
    expect(message).toMatchObject({
      table: emailMessages,
      values: expect.objectContaining({
        sesMessageId: 'ses-1',
        template: 'smoke-test',
        toAddresses: ['ada@example.com'],
        ccAddresses: [],
        bccAddresses: ['team@collabute.com'],
        userId: 'user_1',
        tags: { source: 'test' },
      }),
    });
    expect(body).toMatchObject({
      table: emailMessageBodies,
      values: { messageId: 'msg_1', html: '<p>Hi</p>', expiresAt: new Date('2026-12-17T10:00:00.000Z') },
    });
    const updates = calls.filter((call) => call.op === 'update');
    expect(updates[0]).toMatchObject({ table: emailEvents, set: { messageId: 'msg_1' } });
    expect(updates[1]).toMatchObject({ table: emailMessages, set: expect.objectContaining({ status: 'sent' }) });
  });

  it('does nothing more when SES reused a message id already recorded', async () => {
    const { drizzle, calls } = fakeDb({ select: [], insert: [[]], update: [], delete: [] });

    await new EmailAnalyticsService(drizzle).recordSent({
      sesMessageId: 'ses-1',
      template: 'smoke-test',
      subject: 'Hi',
      from: 'team@collabute.ai',
      to: ['ada@example.com'],
      html: '<p>Hi</p>',
    });
    expect(calls).toHaveLength(1);
  });
});

describe('EmailAnalyticsService.purgeExpiredBodies', () => {
  it('deletes expired HTML and reports how many', async () => {
    const { drizzle, calls } = fakeDb({
      select: [],
      insert: [],
      update: [],
      delete: [[{ messageId: 'msg_1' }, { messageId: 'msg_2' }]],
    });

    await expect(new EmailAnalyticsService(drizzle).purgeExpiredBodies()).resolves.toBe(2);
    expect(calls).toEqual([expect.objectContaining({ op: 'delete', table: emailMessageBodies })]);
  });
});
