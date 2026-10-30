import { AgentMessagesService, AGENT_MESSAGE_RATE_LIMIT } from './agent-messages.service';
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

function makeInbox(deliveryMode: 'IMMEDIATE' | 'BATCHED' | 'OFF' = 'IMMEDIATE') {
  const values = jest.fn().mockReturnValue({
    returning: jest.fn().mockResolvedValue([notificationRow]),
  });
  const insert = jest.fn().mockReturnValue({ values });
  const inbox = new InboxService(
    { db: { insert } } as never,
    { getDeliveryMode: jest.fn(async () => deliveryMode) } as never,
  );
  return { inbox, insert, values };
}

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
      'agent-message:user:user_1',
      AGENT_MESSAGE_RATE_LIMIT,
      3600,
    );
    expect(result).toEqual({ status: 'rate_limited', limit: 30, retryAfterSeconds: 600 });
    expect(create).not.toHaveBeenCalled();
  });

  it('skips the live push when INTERNAL_SERVICE_KEY is not configured', async () => {
    const { inbox } = makeInbox();
    const service = new AgentMessagesService(inbox, { get: () => undefined } as never);

    await service.send(input);
    await flush();

    expect(fetchMock).not.toHaveBeenCalled();
  });
});
