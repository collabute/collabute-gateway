import { EntitlementService } from './entitlement.service';
import { EntitlementCacheService } from './entitlement-cache.service';
import { FakePersonalBillingStore } from './personal-billing.store.fake';
import type { PersonalBillingStore } from './personal-billing.store';

describe('EntitlementService personal plans', () => {
  let store: FakePersonalBillingStore;
  let cache: EntitlementCacheService;
  let service: EntitlementService;

  beforeEach(() => {
    store = new FakePersonalBillingStore();
    cache = new EntitlementCacheService({
      get: (key: string) => (key === 'ENTITLEMENT_CACHE_TTL_MS' ? 30_000 : undefined),
    } as never);
    service = new EntitlementService(
      {} as never,
      {} as never,
      cache,
      store as unknown as PersonalBillingStore,
    );
  });

  async function subscribe(userId: string, tier: string) {
    await store.upsertBilling(userId, {
      stripeSubscriptionId: `sub_${userId}`,
      status: 'active',
      currentTier: tier,
      currentPeriodEnd: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000),
    });
  }

  it('gives a user with no billing row the free plan', async () => {
    const entitlement = await service.getUserEntitlement('user_1');
    expect(entitlement.tier).toBe('free');
    expect(entitlement.gates.canTranscribeMeetings).toBe(false);
    expect(entitlement.gates.canDictate).toBe(true);
  });

  it('stops Lite at 10 meetings and refreshes the cached entitlement on each meeting', async () => {
    await subscribe('user_1', 'lite');
    for (let index = 0; index < 9; index += 1) await service.incrementUserMeetingsUsed('user_1');
    expect((await service.getUserEntitlement('user_1')).gates.canTranscribeMeetings).toBe(true);

    await service.incrementUserMeetingsUsed('user_1');
    const entitlement = await service.getUserEntitlement('user_1');
    expect(entitlement.meetings).toEqual({ included: 10, used: 10 });
    expect(entitlement.gates.canTranscribeMeetings).toBe(false);
    expect(entitlement.gates.reason).toBe('MEETING_LIMIT_REACHED');
  });

  it('stops Pro at 100 meetings and never stops Ultra', async () => {
    await subscribe('pro_user', 'pro');
    await subscribe('ultra_user', 'ultra');
    for (let index = 0; index < 100; index += 1) {
      await service.incrementUserMeetingsUsed('pro_user');
      await service.incrementUserMeetingsUsed('ultra_user');
    }
    expect((await service.getUserEntitlement('pro_user')).gates.canTranscribeMeetings).toBe(false);
    const ultra = await service.getUserEntitlement('ultra_user');
    expect(ultra.meetings).toEqual({ included: null, used: 100 });
    expect(ultra.gates.canTranscribeMeetings).toBe(true);
  });

  it('records Obvee usage once per event key', async () => {
    await subscribe('user_1', 'pro');
    const first = await service.recordObveeUsage('user_1', 'voice_turn:req_1', 30, 'voice_turn');
    const retry = await service.recordObveeUsage('user_1', 'voice_turn:req_1', 30, 'voice_turn');

    expect(first).toEqual({ recorded: true, fromIncluded: 30, fromCredits: 0 });
    expect(retry).toEqual({ recorded: false, fromIncluded: 0, fromCredits: 0 });
    expect((await service.getUserEntitlement('user_1')).obvee.usedSeconds).toBe(30);
  });

  it('spends included seconds, then credits, then closes the gate', async () => {
    await subscribe('user_1', 'pro');
    await store.grantCredits({ userId: 'user_1', seconds: 600, stripeCheckoutSessionId: 'cs_1' });

    await service.recordObveeUsage('user_1', 'a', 5_990, 'voice_turn');
    const crossing = await service.recordObveeUsage('user_1', 'b', 20, 'tts');
    expect(crossing).toEqual({ recorded: true, fromIncluded: 10, fromCredits: 10 });

    let entitlement = await service.getUserEntitlement('user_1');
    expect(entitlement.obvee).toEqual({ includedSeconds: 6000, usedSeconds: 6010, creditSeconds: 590 });
    expect(entitlement.gates.canUseObvee).toBe(true);

    await service.recordObveeUsage('user_1', 'c', 590, 'voice_turn');
    entitlement = await service.getUserEntitlement('user_1');
    expect(entitlement.obvee.creditSeconds).toBe(0);
    expect(entitlement.gates.canUseObvee).toBe(false);
    expect(entitlement.gates.reason).toBe('OBVEE_MINUTES_EXHAUSTED');
  });

  it('gives Ultra 200 included minutes', async () => {
    await subscribe('user_1', 'ultra');
    await service.recordObveeUsage('user_1', 'a', 11_999, 'voice_turn');
    expect((await service.getUserEntitlement('user_1')).gates.canUseObvee).toBe(true);
    await service.recordObveeUsage('user_1', 'b', 1, 'voice_turn');
    expect((await service.getUserEntitlement('user_1')).gates.canUseObvee).toBe(false);
  });

  it('meters a comped Pro user against Pro included seconds', async () => {
    await store.upsertBilling('user_1', {
      compTier: 'pro',
      compUntil: new Date(Date.now() + 24 * 60 * 60 * 1000),
    });
    const result = await service.recordObveeUsage('user_1', 'a', 60, 'voice_turn');
    expect(result.fromIncluded).toBe(60);
    expect((await service.getUserEntitlement('user_1')).tier).toBe('pro');
  });
});
