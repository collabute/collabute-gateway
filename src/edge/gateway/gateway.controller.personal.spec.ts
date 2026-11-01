import { HttpException } from '@nestjs/common';
import { PassThrough } from 'node:stream';
import type { Request, Response } from 'express';
import { GatewayController } from './gateway.controller';
import { TtsController } from './tts.controller';
import { VoiceTokenController } from './voice-token.controller';
import type { IBackendProxy } from '@/edge/proxy/interfaces/backend-proxy.interface';
import type { PermissionsService } from '@/identity/permissions/permissions.service';
import type { ConfigService } from '@/core/config/config.service';
import type { RequestUser } from '@/identity/session/types';
import { EntitlementService } from '@/commerce/billing/entitlement.service';
import { EntitlementCacheService } from '@/commerce/billing/entitlement-cache.service';
import { FakePersonalBillingStore } from '@/commerce/billing/personal-billing.store.fake';
import type { PersonalBillingStore } from '@/commerce/billing/personal-billing.store';

const USER = {
  id: 'user_1',
  email: 'person@example.com',
  name: 'Person',
  activeOrganizationId: 'org_1',
  membership: { role: 'member' },
  permissions: [],
} as unknown as RequestUser;

function request(
  method: string,
  path: string,
  body: unknown = {},
  headers: Record<string, string> = {},
): Request {
  return { headers, method, path, body, user: USER } as unknown as Request;
}

function response(statusCode = 200): Response {
  return { statusCode } as Response;
}

async function denial(promise: Promise<unknown>): Promise<{ status: number; body: unknown }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) {
      return { status: error.getStatus(), body: error.getResponse() };
    }
    throw error;
  }
  throw new Error('expected the request to be refused');
}

describe('GatewayController with personal plans (BILLING_V2=1)', () => {
  const previousFlag = process.env.BILLING_V2;
  let store: FakePersonalBillingStore;
  let entitlementService: EntitlementService;
  let backendProxy: jest.Mocked<IBackendProxy>;
  let controller: GatewayController;

  beforeAll(() => {
    process.env.BILLING_V2 = '1';
  });

  afterAll(() => {
    if (previousFlag === undefined) delete process.env.BILLING_V2;
    else process.env.BILLING_V2 = previousFlag;
  });

  beforeEach(() => {
    store = new FakePersonalBillingStore();
    const cache = new EntitlementCacheService({ get: () => 30_000 } as never);
    entitlementService = new EntitlementService(
      {} as never,
      { getStatus: jest.fn(() => Promise.reject(new Error('org billing must not be read'))) } as never,
      cache,
      store as unknown as PersonalBillingStore,
    );
    backendProxy = {
      proxyRequest: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<IBackendProxy>;
    controller = new GatewayController(
      backendProxy,
      { canUseIntegration: jest.fn().mockResolvedValue(true) } as unknown as PermissionsService,
      entitlementService,
      { get: jest.fn(() => undefined) } as unknown as ConfigService,
    );
  });

  async function subscribe(tier: string, status = 'active') {
    await store.upsertBilling(USER.id, {
      stripeSubscriptionId: 'sub_1',
      status,
      currentTier: tier,
      currentPeriodEnd: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000),
    });
    // Webhook writes invalidate the cached entitlement; do the same here.
    entitlementService.invalidateUser(USER.id);
  }

  describe('meetings', () => {
    it('refuses a free user with 403 PLAN_REQUIRED_LITE', async () => {
      const result = await denial(
        controller.handleRequest(request('POST', '/api/meetings'), response()),
      );
      expect(result).toEqual({
        status: 403,
        body: {
          code: 'PLAN_REQUIRED_LITE',
          message: expect.stringContaining('Lite plan'),
          requiredTier: 'lite',
        },
      });
      expect(backendProxy.proxyRequest).not.toHaveBeenCalled();
    });

    it('counts each started meeting and stops Lite at 10 with 402', async () => {
      await subscribe('lite');
      for (let index = 0; index < 10; index += 1) {
        await controller.handleRequest(request('POST', '/api/meetings/quick-start'), response());
      }
      expect((await entitlementService.getUserEntitlement(USER.id)).meetings.used).toBe(10);

      const result = await denial(
        controller.handleRequest(request('POST', '/api/meetings'), response()),
      );
      expect(result.status).toBe(402);
      expect(result.body).toMatchObject({ code: 'MEETING_LIMIT_REACHED', requiredTier: 'pro' });
      expect((result.body as { message: string }).message).toContain('meeting limit');
      expect(backendProxy.proxyRequest).toHaveBeenCalledTimes(10);
    });

    it('does not count a meeting the backend refused', async () => {
      await subscribe('lite');
      await controller.handleRequest(request('POST', '/api/meetings'), response(500));
      expect((await entitlementService.getUserEntitlement(USER.id)).meetings.used).toBe(0);
    });
  });

  describe('Obvee voice', () => {
    it.each(['/api/chat/voice-turn', '/api/chat/voice-decision'])(
      'refuses %s below Pro with 403 PLAN_REQUIRED_PRO',
      async (path) => {
        await subscribe('lite');
        const result = await denial(controller.handleRequest(request('POST', path), response()));
        expect(result.status).toBe(403);
        expect(result.body).toMatchObject({
          code: 'PLAN_REQUIRED_PRO',
          requiredTier: 'pro',
          obvee: { includedLeftSeconds: 0, creditSeconds: 0 },
        });
      },
    );

    it('gates agent jobs only when voice started them', async () => {
      await controller.handleRequest(request('POST', '/api/agent-jobs', { prompt: 'x' }), response());
      expect(backendProxy.proxyRequest).toHaveBeenCalledTimes(1);

      const result = await denial(
        controller.handleRequest(
          request('POST', '/api/agent-jobs', { prompt: 'x', source: 'voice' }),
          response(),
        ),
      );
      expect(result.body).toMatchObject({ code: 'PLAN_REQUIRED_PRO' });
    });

    it('meters a voice turn once per request id', async () => {
      await subscribe('pro');
      const body = { transcript: 'one two three four five six seven', audioDurationMs: 3_000 };
      const headers = { 'x-request-id': 'req_1' };
      await controller.handleRequest(request('POST', '/api/chat/voice-turn', body, headers), response());
      await controller.handleRequest(request('POST', '/api/chat/voice-turn', body, headers), response());

      // 7 words: 3 s sits inside 7/3.5 = 2 s and 7/1.5 = 4.7 s.
      expect([...store.events.entries()]).toEqual([
        ['user_1\u0000voice_turn:req_1', { seconds: 3, source: 'voice_turn' }],
      ]);
      expect((await entitlementService.getUserEntitlement(USER.id)).obvee.usedSeconds).toBe(3);
    });

    it('falls back to a hash of user and body for the event key', async () => {
      await subscribe('pro');
      const body = { transcript: 'hello there' };
      await controller.handleRequest(request('POST', '/api/chat/voice-turn', body), response());
      await controller.handleRequest(request('POST', '/api/chat/voice-turn', body), response());
      const keys = [...store.events.keys()];
      expect(keys).toHaveLength(1);
      const [userId, eventKey] = keys[0]!.split(String.fromCharCode(0));
      expect(userId).toBe('user_1');
      expect(eventKey).toMatch(/^voice_turn:sha256:[0-9a-f]{64}$/);
    });

    it('uses credits after included minutes, then refuses with 402', async () => {
      await subscribe('pro');
      await store.grantCredits({ userId: USER.id, seconds: 600, stripeCheckoutSessionId: 'cs_1' });
      await entitlementService.recordObveeUsage(USER.id, 'seed', 6_000, 'voice_turn');

      await controller.handleRequest(
        request('POST', '/api/chat/voice-turn', { audioDurationMs: 600_000 }, { 'x-request-id': 'r1' }),
        response(),
      );
      // 120 s cap without a transcript, paid from credits.
      expect((await entitlementService.getUserEntitlement(USER.id)).obvee.creditSeconds).toBe(480);

      await entitlementService.recordObveeUsage(USER.id, 'drain', 480, 'voice_turn');
      const result = await denial(
        controller.handleRequest(request('POST', '/api/chat/voice-turn'), response()),
      );
      expect(result).toEqual({
        status: 402,
        body: {
          code: 'OBVEE_MINUTES_EXHAUSTED',
          message: expect.stringContaining('Obvee minutes'),
          obvee: { includedLeftSeconds: 0, creditSeconds: 0 },
        },
      });
    });
  });

  it('keeps the free AI quota and counts AI actions per user', async () => {
    for (let index = 0; index < 100; index += 1) {
      await controller.handleRequest(request('POST', '/api/chat/stream'), response());
    }
    const result = await denial(
      controller.handleRequest(request('POST', '/api/chat/stream'), response()),
    );
    expect(result).toMatchObject({ status: 402, body: { code: 'FREE_QUOTA_EXCEEDED', requiredTier: 'lite' } });
  });

  it('requires Lite for premium integrations', async () => {
    const result = await denial(
      controller.handleRequest(request('GET', '/api/linear/issues'), response()),
    );
    expect(result).toMatchObject({ status: 403, body: { code: 'PLAN_REQUIRED_LITE' } });

    await subscribe('lite');
    await controller.handleRequest(request('GET', '/api/linear/issues'), response());
    expect(backendProxy.proxyRequest).toHaveBeenCalledTimes(1);
  });

  it('blocks a past-due user with 402 PAST_DUE', async () => {
    await subscribe('ultra', 'past_due');
    const result = await denial(
      controller.handleRequest(request('POST', '/api/meetings'), response()),
    );
    expect(result).toMatchObject({ status: 402, body: { code: 'PAST_DUE' } });
  });

  it('leaves billing routes open', async () => {
    await controller.handleRequest(request('POST', '/api/billing/credits/checkout'), response());
    expect(backendProxy.proxyRequest).toHaveBeenCalledTimes(1);
  });

  describe('TTS', () => {
    function ttsResponse() {
      const stream = new PassThrough();
      return Object.assign(stream, {
        status: jest.fn(),
        setHeader: jest.fn(),
        socket: null,
      }) as unknown as Response;
    }

    it('meters spoken replies at 15 characters a second', async () => {
      await subscribe('pro');
      const tts = new TtsController(
        entitlementService,
        { isAvailable: () => false } as never,
        { stream: jest.fn().mockResolvedValue(new ReadableStream({ start: (c) => c.close() })) } as never,
      );
      await tts.speak(USER, { text: 'x'.repeat(150) }, ttsResponse(), 'tts_req_1');
      expect([...store.events.entries()]).toEqual([
        ['user_1\u0000tts:tts_req_1', { seconds: 10, source: 'tts' }],
      ]);
    });

    it('refuses Lite with PLAN_REQUIRED_PRO before speaking', async () => {
      await subscribe('lite');
      const stream = jest.fn();
      const tts = new TtsController(entitlementService, { isAvailable: () => false } as never, {
        stream,
      } as never);
      const result = await denial(tts.speak(USER, { text: 'hello' }, ttsResponse()));
      expect(result.body).toMatchObject({ code: 'PLAN_REQUIRED_PRO' });
      expect(stream).not.toHaveBeenCalled();
    });
  });

  describe('voice token (dictation)', () => {
    it('is allowed on every plan, even past due, and is not metered', async () => {
      await subscribe('lite', 'past_due');
      const controller = new VoiceTokenController(
        entitlementService,
        { isAvailable: () => false } as never,
        { mint: jest.fn().mockResolvedValue({ token: 'vcst_x' }) } as never,
      );
      await expect(controller.create(USER, { setHeader: jest.fn() } as never)).resolves.toEqual({
        token: 'vcst_x',
      });
      expect(store.events.size).toBe(0);
    });
  });
});
