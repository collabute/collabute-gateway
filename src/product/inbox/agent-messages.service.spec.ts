import { createHash } from 'node:crypto';
import { AgentMessagesService, AGENT_MESSAGE_RATE_LIMIT } from './agent-messages.service';
import { notificationDigestQueue, userNotifications } from '@/database/schema';
import { InboxService } from './inbox.service';

const notificationRow = {
  id: 'notif_1',
  title: 'Build finished',
  description: 'All green',
  type: 'AGENT_MESSAGE',
  category: 'AGENT_MESSAGES',
  sourceType: 'AGENT',
  sourceId: 'pat_tok_1',
  actionUrl: '/activity',
  read: false,
  createdAt: new Date('2026-10-30T10:00:00Z'),
  metadata: { agent: { id: 'pat_tok_1', label: 'Claude Code' }, priority: 'normal' },
};

const input = {
  userId: 'user_1',
  organizationId: 'org_1',
  title: 'Build finished',
  body: 'All green',
  actionUrl: '/activity',
  priority: 'normal' as const,
  agent: { id: 'pat_tok_1', label: 'Claude Code' },
};

function makeInbox(
  deliveryMode: 'IMMEDIATE' | 'BATCHED' | 'OFF' = 'IMMEDIATE',
  pushProducer?: { deliver: jest.Mock },
) {
  const values = jest.fn().mockReturnValue({
    returning: jest.fn().mockResolvedValue([notificationRow]),
  });
  const insert = jest.fn().mockReturnValue({ values });
  const inbox = new InboxService(
    { db: { insert } } as never,
    { getDeliveryMode: jest.fn(async () => deliveryMode) } as never,
    pushProducer as never,
  );
  return { inbox, insert, values };
}

const hashedKey = (userId: string) =>
  `agent-message:user:${createHash('sha256').update(userId).digest('hex')}`;

const config = {
  get: (key: string) =>
    ({ INTERNAL_SERVICE_KEY: 'secret', MEETING_SERVICE_URL: 'http://meeting:3001/' })[key],
};

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('AgentMessagesService', () => {
  const originalFetch = global.fetch;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    fetchMock = jest.fn(async () => ({ ok: true, status: 200 }));
    global.fetch = fetchMock as never;
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('writes an AGENT_MESSAGE through InboxService.create with the contract shape', async () => {
    const { inbox, values } = makeInbox();
    const create = jest.spyOn(inbox, 'create');
    const service = new AgentMessagesService(inbox, config as never);

    const result = await service.send(input);

    expect(result).toMatchObject({ status: 'delivered', notification: { id: 'notif_1' } });
    expect(create).toHaveBeenCalledWith({
      userId: 'user_1',
      organizationId: 'org_1',
      type: 'AGENT_MESSAGE',
      category: 'AGENT_MESSAGES',
      title: 'Build finished',
      description: 'All green',
      sourceType: 'AGENT',
      sourceId: 'pat_tok_1',
      actionUrl: '/activity',
      metadata: { agent: { id: 'pat_tok_1', label: 'Claude Code' }, priority: 'normal' },
    });
    expect(values).toHaveBeenCalledWith(expect.objectContaining({ type: 'AGENT_MESSAGE' }));
  });

  it('pushes the new item live through meeting-service', async () => {
    const { inbox } = makeInbox();
    const service = new AgentMessagesService(inbox, config as never);

    await service.send(input);
    await flush();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://meeting:3001/internal/emit-inbox-notification');
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({ 'x-internal-key': 'secret' });
    expect(JSON.parse(init.body as string)).toEqual({
      userId: 'user_1',
      notification: expect.objectContaining({
        id: 'notif_1',
        type: 'AGENT_MESSAGE',
        sourceType: 'AGENT',
        createdAt: '2026-10-30T10:00:00.000Z',
      }),
    });
  });

  it('still succeeds when the live push fails', async () => {
    fetchMock.mockRejectedValue(new Error('ECONNREFUSED'));
    const { inbox } = makeInbox();
    const service = new AgentMessagesService(inbox, config as never);

    const result = await service.send(input);
    await flush();

    expect(result.status).toBe('delivered');
    expect(fetchMock).toHaveBeenCalled();
  });

  it('still succeeds when meeting-service answers with an error status', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500 });
    const { inbox } = makeInbox();
    const service = new AgentMessagesService(inbox, config as never);

    await expect(service.send(input)).resolves.toMatchObject({ status: 'delivered' });
    await flush();
  });

  it('skips the write and the push when the user turned AGENT_MESSAGES off', async () => {
    const { inbox, insert } = makeInbox('OFF');
    const service = new AgentMessagesService(inbox, config as never);

    const result = await service.send(input);
    await flush();

    expect(result).toEqual({ status: 'skipped', reason: 'delivery_mode_off' });
    expect(insert).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it(`allows ${AGENT_MESSAGE_RATE_LIMIT} messages per user per hour, then refuses`, async () => {
    const { inbox } = makeInbox();
    const create = jest.spyOn(inbox, 'create');
    const service = new AgentMessagesService(inbox, config as never);

    for (let i = 0; i < AGENT_MESSAGE_RATE_LIMIT; i++) {
      await expect(service.send(input)).resolves.toMatchObject({ status: 'delivered' });
    }
    const limited = await service.send(input);

    expect(limited).toMatchObject({ status: 'rate_limited', limit: AGENT_MESSAGE_RATE_LIMIT });
    expect((limited as { retryAfterSeconds: number }).retryAfterSeconds).toBeGreaterThan(0);
    expect(create).toHaveBeenCalledTimes(AGENT_MESSAGE_RATE_LIMIT);

    // Another user has their own budget.
    await expect(service.send({ ...input, userId: 'user_2' })).resolves.toMatchObject({
      status: 'delivered',
    });
  });

  it('uses the shared Redis window when Redis is available', async () => {
    const { inbox } = makeInbox();
    const create = jest.spyOn(inbox, 'create');
    const redis = {
      isAvailable: () => true,
      consumeFixedWindow: jest.fn(async () => ({
        allowed: false,
        count: 31,
        retryAfterSeconds: 600,
      })),
    };
    const service = new AgentMessagesService(inbox, config as never, redis as never);

    const result = await service.send(input);

    expect(redis.consumeFixedWindow).toHaveBeenCalledWith(
      hashedKey('user_1'),
      AGENT_MESSAGE_RATE_LIMIT,
      3600,
    );
    expect(result).toEqual({ status: 'rate_limited', limit: 30, retryAfterSeconds: 600 });
    expect(create).not.toHaveBeenCalled();
  });

  it('fails open onto the local limit when Redis throws', async () => {
    const { inbox } = makeInbox();
    const create = jest.spyOn(inbox, 'create');
    const redis = {
      isAvailable: () => true,
      consumeFixedWindow: jest.fn(async () => {
        throw new Error('ECONNRESET');
      }),
    };
    const service = new AgentMessagesService(inbox, config as never, redis as never);

    for (let i = 0; i < AGENT_MESSAGE_RATE_LIMIT; i++) {
      await expect(service.send(input)).resolves.toMatchObject({ status: 'delivered' });
    }
    await expect(service.send(input)).resolves.toMatchObject({ status: 'rate_limited' });

    expect(redis.consumeFixedWindow).toHaveBeenCalledTimes(AGENT_MESSAGE_RATE_LIMIT + 1);
    expect(create).toHaveBeenCalledTimes(AGENT_MESSAGE_RATE_LIMIT);
    const buckets = (service as unknown as { localBuckets: Map<string, unknown> }).localBuckets;
    expect([...buckets.keys()]).toEqual([hashedKey('user_1')]);
  });

  it('drops expired local windows', async () => {
    jest.useFakeTimers({ now: new Date('2026-10-30T10:00:00Z'), doNotFake: ['setImmediate'] });
    try {
      const { inbox } = makeInbox();
      const service = new AgentMessagesService(inbox, config as never);
      const buckets = (service as unknown as { localBuckets: Map<string, unknown> }).localBuckets;

      await service.send(input);
      await service.send({ ...input, userId: 'user_2' });
      expect(buckets.size).toBe(2);

      jest.setSystemTime(new Date('2026-10-30T11:00:01Z'));
      await service.send({ ...input, userId: 'user_3' });

      expect([...buckets.keys()]).toEqual([hashedKey('user_3')]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('delivers immediately when AGENT_MESSAGES is stored as BATCHED', async () => {
    const { inbox, insert } = makeInbox('BATCHED');
    const service = new AgentMessagesService(inbox, config as never);

    const result = await service.send(input);
    await flush();

    expect(result).toMatchObject({ status: 'delivered', notification: { id: 'notif_1' } });
    expect(insert).toHaveBeenCalledTimes(1);
    expect(insert).toHaveBeenCalledWith(userNotifications);
    expect(insert).not.toHaveBeenCalledWith(notificationDigestQueue);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('names the agent in the iOS push: label as title, message as body', async () => {
    const deliver = jest.fn(async () => undefined);
    const { inbox } = makeInbox('IMMEDIATE', { deliver });
    const service = new AgentMessagesService(inbox, config as never);

    await service.send(input);
    await flush();

    expect(deliver).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user_1',
        title: 'Claude Code',
        body: 'Build finished',
        collapseId: 'inbox:notif_1',
      }),
    );
  });

  it('keeps title and description for other notification types in the iOS push', async () => {
    const deliver = jest.fn(async () => undefined);
    const { inbox } = makeInbox('IMMEDIATE', { deliver });

    await inbox.create({
      userId: 'user_1',
      organizationId: 'org_1',
      type: 'TASK_CREATED',
      title: 'New task',
      description: 'Fix login',
      metadata: { agent: { id: 'x', label: 'Ignored' } },
    });
    await flush();

    expect(deliver).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'New task', body: 'Fix login' }),
    );
  });

  it('skips the live push when INTERNAL_SERVICE_KEY is not configured', async () => {
    const { inbox } = makeInbox();
    const service = new AgentMessagesService(inbox, { get: () => undefined } as never);

    await service.send(input);
    await flush();

    expect(fetchMock).not.toHaveBeenCalled();
  });
});
