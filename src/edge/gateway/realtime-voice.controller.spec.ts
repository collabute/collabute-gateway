import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { RequestUser } from '@/identity/session/types';
import { EntitlementService } from '@/commerce/billing/entitlement.service';
import { EntitlementCacheService } from '@/commerce/billing/entitlement-cache.service';
import { FakePersonalBillingStore } from '@/commerce/billing/personal-billing.store.fake';
import type { PersonalBillingStore } from '@/commerce/billing/personal-billing.store';
import { RealtimeVoiceController, clampReportSeconds } from './realtime-voice.controller';
import { RealtimeVoiceModelNotAllowedError } from './realtime-voice.service';

const USER = { id: 'user_1', activeOrganizationId: 'org_1' } as RequestUser;
const TOKEN = {
  token: 'vcst_abc',
  url: 'wss://ai-gateway.vercel.sh/v4/ai/realtime-model?ai-model-id=spacexai%2Fgrok-voice-3.0',
  model: 'spacexai/grok-voice-3.0',
  voice: '',
  expiresAt: '2030-01-01T00:00:00.000Z',
  sessionId: 'session-1',
};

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

function makeRedis() {
  return {
    isAvailable: jest.fn(() => true),
    consumeFixedWindow: jest.fn().mockResolvedValue({
      allowed: true,
      count: 1,
      retryAfterSeconds: 600,
    }),
  };
}

function makeVoice() {
  return {
    settings: jest.fn(() => ({ model: TOKEN.model, voice: '' })),
    mint: jest.fn().mockResolvedValue(TOKEN),
  };
}

describe('clampReportSeconds', () => {
  it.each([
    [-5, 0],
    [0, 0],
    [0.2, 1],
    [30, 30],
    [59.5, 60],
    [60, 60],
    [61, 60],
    [3_600, 60],
  ])('clamps %p to %p', (input, expected) => {
    expect(clampReportSeconds(input)).toBe(expected);
  });
});

describe('RealtimeVoiceController with personal plans (BILLING_V2=1)', () => {
  const previousFlag = process.env.BILLING_V2;
  let store: FakePersonalBillingStore;
  let entitlementService: EntitlementService;
  let redis: ReturnType<typeof makeRedis>;
  let voice: ReturnType<typeof makeVoice>;
  let controller: RealtimeVoiceController;
  const response = { setHeader: jest.fn() };

  beforeAll(() => {
    process.env.BILLING_V2 = '1';
  });

  afterAll(() => {
    if (previousFlag === undefined) delete process.env.BILLING_V2;
    else process.env.BILLING_V2 = previousFlag;
  });

  beforeEach(() => {
    jest.clearAllMocks();
    store = new FakePersonalBillingStore();
    entitlementService = new EntitlementService(
      {} as never,
      {
        getStatus: jest.fn(() => Promise.reject(new Error('org billing must not be read'))),
      } as never,
      new EntitlementCacheService({ get: () => 30_000 } as never),
      store as unknown as PersonalBillingStore,
    );
    redis = makeRedis();
    voice = makeVoice();
    controller = new RealtimeVoiceController(entitlementService, redis as never, voice as never);
  });

  async function subscribe(tier: string, status = 'active') {
    await store.upsertBilling(USER.id, {
      stripeSubscriptionId: 'sub_1',
      status,
      currentTier: tier,
      currentPeriodEnd: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000),
    });
    entitlementService.invalidateUser(USER.id);
  }

  async function grantCredits(seconds: number) {
    await store.grantCredits({ userId: USER.id, seconds, stripeCheckoutSessionId: 'cs_1' });
    entitlementService.invalidateUser(USER.id);
  }

  describe('POST /api/ai/realtime-voice-token', () => {
    it.each(['free', 'lite'])('refuses %s with 403 PLAN_REQUIRED_PRO', async (tier) => {
      if (tier !== 'free') await subscribe(tier);
      const result = await denial(controller.createToken(USER, response as never));
      expect(result).toEqual({
        status: 403,
        body: {
          code: 'PLAN_REQUIRED_PRO',
          message: expect.stringContaining('Pro plan'),
          requiredTier: 'pro',
          obvee: { includedLeftSeconds: 0, creditSeconds: 0 },
        },
      });
      expect(voice.mint).not.toHaveBeenCalled();
    });

    it('refuses a Lite user even with purchased credits', async () => {
      await subscribe('lite');
      await grantCredits(600);
      const result = await denial(controller.createToken(USER, response as never));
      expect(result.status).toBe(403);
      expect(voice.mint).not.toHaveBeenCalled();
    });

    it.each(['pro', 'ultra'])('mints a token for %s', async (tier) => {
      await subscribe(tier);
      await expect(controller.createToken(USER, response as never)).resolves.toEqual(TOKEN);
      expect(redis.consumeFixedWindow).toHaveBeenCalledTimes(2);
      expect(response.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    });

    it('refuses Pro with 402 OBVEE_MINUTES_EXHAUSTED once included minutes are gone', async () => {
      await subscribe('pro');
      await entitlementService.recordObveeUsage(USER.id, 'seed', 6_000, 'voice_turn');
      const result = await denial(controller.createToken(USER, response as never));
      expect(result).toEqual({
        status: 402,
        body: {
          code: 'OBVEE_MINUTES_EXHAUSTED',
          message: expect.any(String),
          obvee: { includedLeftSeconds: 0, creditSeconds: 0 },
        },
      });
      expect(voice.mint).not.toHaveBeenCalled();
    });

    it('mints for Pro on credits after included minutes are gone', async () => {
      await subscribe('pro');
      await entitlementService.recordObveeUsage(USER.id, 'seed', 6_000, 'voice_turn');
      await grantCredits(600);
      await expect(controller.createToken(USER, response as never)).resolves.toEqual(TOKEN);
    });

    it('refuses a past-due subscription with 402 PAST_DUE', async () => {
      await subscribe('ultra', 'past_due');
      const result = await denial(controller.createToken(USER, response as never));
      expect(result.status).toBe(402);
      expect(result.body).toMatchObject({ code: 'PAST_DUE' });
      expect(voice.mint).not.toHaveBeenCalled();
    });

    it('refuses with 503 REALTIME_VOICE_MODEL_NOT_ALLOWED when config names a non-ZDR model', async () => {
      await subscribe('pro');
      voice.settings.mockImplementation(() => {
        throw new RealtimeVoiceModelNotAllowedError('openai/gpt-live-1');
      });
      const result = await denial(controller.createToken(USER, response as never));
      expect(result.status).toBe(503);
      expect(result.body).toMatchObject({ code: 'REALTIME_VOICE_MODEL_NOT_ALLOWED' });
      expect(voice.mint).not.toHaveBeenCalled();
      expect(redis.consumeFixedWindow).not.toHaveBeenCalled();
    });

    it('returns 429 with Retry-After when a limit is exceeded', async () => {
      await subscribe('pro');
      redis.consumeFixedWindow
        .mockResolvedValueOnce({ allowed: false, count: 31, retryAfterSeconds: 42 })
        .mockResolvedValueOnce({ allowed: true, count: 1, retryAfterSeconds: 3600 });
      const result = await denial(controller.createToken(USER, response as never));
      expect(result.status).toBe(429);
      expect(response.setHeader).toHaveBeenCalledWith('Retry-After', '42');
      expect(voice.mint).not.toHaveBeenCalled();
    });

    it('maps a mint failure to 503 REALTIME_VOICE_UNAVAILABLE', async () => {
      await subscribe('pro');
      voice.mint.mockRejectedValue(new Error('upstream 500'));
      await expect(controller.createToken(USER, response as never)).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    });
  });

  describe('POST /api/ai/realtime-voice-usage', () => {
    beforeEach(async () => {
      await subscribe('pro');
    });

    it('records a report and returns the seconds left', async () => {
      await expect(
        controller.reportUsage(
          USER,
          { sessionId: 'session-1', seq: 0, seconds: 30 },
          response as never,
        ),
      ).resolves.toEqual({
        metered: true,
        recorded: true,
        seconds: 30,
        includedLeftSeconds: 5_970,
        creditSeconds: 0,
        remainingSeconds: 5_970,
      });
      expect([...store.events.entries()]).toEqual([
        [`${USER.id}\u0000realtime:session-1:0`, { seconds: 30, source: 'voice_turn' }],
      ]);
    });

    it('clamps each report to 60 s', async () => {
      const result = await controller.reportUsage(
        USER,
        { sessionId: 'session-1', seq: 0, seconds: 900 },
        response as never,
      );
      expect(result).toMatchObject({ recorded: true, seconds: 60, remainingSeconds: 5_940 });
    });

    it('does not record zero or negative reports', async () => {
      const result = await controller.reportUsage(
        USER,
        { sessionId: 'session-1', seq: 0, seconds: -10 },
        response as never,
      );
      expect(result).toMatchObject({ recorded: false, seconds: 0, remainingSeconds: 6_000 });
      expect(store.events.size).toBe(0);
    });

    it('bills a retried (sessionId, seq) once', async () => {
      const body = { sessionId: 'session-1', seq: 3, seconds: 30 };
      await controller.reportUsage(USER, body, response as never);
      const retry = await controller.reportUsage(USER, body, response as never);
      expect(retry).toMatchObject({ recorded: false, remainingSeconds: 5_970 });

      const next = await controller.reportUsage(
        USER,
        { sessionId: 'session-1', seq: 4, seconds: 30 },
        response as never,
      );
      expect(next).toMatchObject({ recorded: true, remainingSeconds: 5_940 });
      expect(store.events.size).toBe(2);
    });

    it('draws credits after included seconds and reports 0 when both are gone', async () => {
      await entitlementService.recordObveeUsage(USER.id, 'seed', 5_990, 'voice_turn');
      await grantCredits(20);

      const first = await controller.reportUsage(
        USER,
        { sessionId: 's', seq: 0, seconds: 25 },
        response as never,
      );
      expect(first).toMatchObject({
        includedLeftSeconds: 0,
        creditSeconds: 5,
        remainingSeconds: 5,
      });

      const last = await controller.reportUsage(
        USER,
        { sessionId: 's', seq: 1, seconds: 30 },
        response as never,
      );
      expect(last).toMatchObject({ recorded: true, remainingSeconds: 0 });
    });

    it('still records usage when the user has run out (the final report)', async () => {
      await entitlementService.recordObveeUsage(USER.id, 'seed', 6_000, 'voice_turn');
      const result = await controller.reportUsage(
        USER,
        { sessionId: 's', seq: 9, seconds: 12 },
        response as never,
      );
      expect(result).toMatchObject({ recorded: true, remainingSeconds: 0 });
    });

    it.each([
      {},
      { sessionId: 'session-1', seconds: 10 },
      { sessionId: 'session-1', seq: -1, seconds: 10 },
      { sessionId: 'session-1', seq: 1.5, seconds: 10 },
      { sessionId: 'bad id!', seq: 0, seconds: 10 },
      { sessionId: 'session-1', seq: 0, seconds: '10' },
    ])('rejects malformed body %p with 400', async (body) => {
      await expect(controller.reportUsage(USER, body, response as never)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(store.events.size).toBe(0);
    });

    it('keeps metering when the limiter is down, even in production', async () => {
      const previous = process.env.NODE_ENV;
      process.env.NODE_ENV = 'production';
      redis.isAvailable.mockReturnValue(false);
      try {
        await expect(
          controller.reportUsage(USER, { sessionId: 's', seq: 0, seconds: 10 }, response as never),
        ).resolves.toMatchObject({ recorded: true });
      } finally {
        process.env.NODE_ENV = previous;
      }
    });

    it('returns 503 so the client retries when recording fails', async () => {
      jest
        .spyOn(entitlementService, 'recordObveeUsage')
        .mockRejectedValueOnce(new Error('db down'));
      const result = await denial(
        controller.reportUsage(USER, { sessionId: 's', seq: 0, seconds: 10 }, response as never),
      );
      expect(result).toEqual({
        status: 503,
        body: { code: 'REALTIME_VOICE_USAGE_UNAVAILABLE' },
      });
    });
  });
});

describe('RealtimeVoiceController with organization billing (BILLING_V2 off)', () => {
  const previousFlag = process.env.BILLING_V2;
  const entitlement = {
    getEntitlement: jest.fn(),
    getUserEntitlement: jest.fn(),
    recordObveeUsage: jest.fn(),
  };
  const redis = makeRedis();
  const voice = makeVoice();
  const response = { setHeader: jest.fn() };
  const controller = new RealtimeVoiceController(
    entitlement as never,
    redis as never,
    voice as never,
  );

  beforeAll(() => {
    delete process.env.BILLING_V2;
  });

  afterAll(() => {
    if (previousFlag !== undefined) process.env.BILLING_V2 = previousFlag;
  });

  beforeEach(() => {
    jest.clearAllMocks();
    entitlement.getEntitlement.mockResolvedValue({ gates: { canUseAI: true } });
  });

  it('mints when the workspace can use AI', async () => {
    await expect(controller.createToken(USER, response as never)).resolves.toEqual(TOKEN);
    expect(entitlement.getEntitlement).toHaveBeenCalledWith('org_1');
    expect(entitlement.getUserEntitlement).not.toHaveBeenCalled();
  });

  it('refuses with 403 when the workspace cannot use AI', async () => {
    entitlement.getEntitlement.mockResolvedValue({
      gates: { canUseAI: false, reason: 'SUBSCRIPTION_REQUIRED' },
    });
    const result = await denial(controller.createToken(USER, response as never));
    expect(result).toEqual({
      status: 403,
      body: { code: 'SUBSCRIPTION_REQUIRED', message: expect.any(String) },
    });
    expect(voice.mint).not.toHaveBeenCalled();
  });

  it('refuses without an active organization', async () => {
    await expect(
      controller.createToken({ id: 'user_1' } as RequestUser, response as never),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('accepts usage reports without metering them', async () => {
    await expect(
      controller.reportUsage(USER, { sessionId: 's', seq: 0, seconds: 90 }, response as never),
    ).resolves.toEqual({ metered: false, recorded: false, seconds: 60, remainingSeconds: null });
    expect(entitlement.recordObveeUsage).not.toHaveBeenCalled();
  });
});
