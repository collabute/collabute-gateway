import { AppSumoLicensingService, hashClaimToken } from './appsumo-licensing.service';
import { FakeAppSumoStore } from './appsumo.store.fake';
import { planForAppSumoTier, type AppSumoWebhookPayload } from './appsumo.types';

const KEY_1 = '3794577c-3dbc-11ec-9bbc-0242ac130002';
const KEY_2 = 'c86ad3d7-3942-4d11-8814-b0bd81971691';
const KEY_3 = 'c8e57fa3-ea5b-4c39-a2bf-74f7f51d01b0';
const ADDON = '9204570c-7832-47e2-8708-efb67d702995';
const USER = 'user_1';

function event(overrides: Partial<AppSumoWebhookPayload>): AppSumoWebhookPayload {
  return {
    license_key: KEY_1,
    event: 'purchase',
    license_status: 'inactive',
    event_timestamp: 1318781876406,
    created_at: 1318738512,
    tier: 1,
    test: false,
    ...overrides,
  };
}

describe('AppSumo tier mapping', () => {
  it('maps tiers 1/2/3 to Lite/Pro/Ultra and nothing else', () => {
    expect(planForAppSumoTier(1)).toBe('lite');
    expect(planForAppSumoTier(2)).toBe('pro');
    expect(planForAppSumoTier(3)).toBe('ultra');
    expect(planForAppSumoTier(0)).toBeNull();
    expect(planForAppSumoTier(4)).toBeNull();
    expect(planForAppSumoTier(null)).toBeNull();
  });
});

describe('AppSumoLicensingService', () => {
  let store: FakeAppSumoStore;
  let entitlements: { invalidateUser: jest.Mock };
  let service: AppSumoLicensingService;

  beforeEach(() => {
    store = new FakeAppSumoStore();
    entitlements = { invalidateUser: jest.fn() };
    service = new AppSumoLicensingService(store, entitlements as never);
  });

  async function linkToUser(licenseKey: string) {
    const token = await service.startClaim(licenseKey);
    await expect(
      service.completeClaim(token, { id: USER, activeOrganizationId: 'org_1' }),
    ).resolves.toMatchObject({
      outcome: 'linked',
    });
  }

  it('logs test events without touching licenses', async () => {
    for (const name of ['purchase', 'activate', 'deactivate', 'upgrade', 'downgrade', 'migrate']) {
      await service.handleWebhook(
        event({ event: name, test: true, license_key: '00000000-aaaa-1111-bbbb-abcdef012345' }),
      );
    }
    expect(store.events).toHaveLength(6);
    expect(store.events.every((record) => record.test)).toBe(true);
    expect(store.licenses.size).toBe(0);
    expect(store.lifetimeTiers.size).toBe(0);
  });

  it('records a purchase as an inactive license', async () => {
    await service.handleWebhook(event({ event: 'purchase', tier: 2 }));
    expect(store.licenses.get(KEY_1)).toMatchObject({ status: 'inactive', tier: 2 });
    expect(store.events).toEqual([
      expect.objectContaining({ licenseKey: KEY_1, event: 'purchase', test: false }),
    ]);
  });

  it('activates idempotently and grants the tier once the license is linked', async () => {
    await service.handleWebhook(event({ event: 'purchase' }));
    await service.handleWebhook(event({ event: 'activate', tier: 2 }));
    const firstActivation = store.licenses.get(KEY_1)?.activatedAt;
    await linkToUser(KEY_1);
    expect(store.lifetimeTiers.get(USER)).toBe('pro');

    await service.handleWebhook(event({ event: 'activate', tier: 2 }));

    expect(store.licenses.get(KEY_1)).toMatchObject({ status: 'active', tier: 2, userId: USER });
    expect(store.licenses.get(KEY_1)?.activatedAt).toBe(firstActivation);
    expect(store.lifetimeTiers.get(USER)).toBe('pro');
    expect(entitlements.invalidateUser).toHaveBeenCalledWith(USER);
  });

  it('applies the tier when the license is linked before the activate webhook arrives', async () => {
    await linkToUser(KEY_1);
    expect(store.lifetimeTiers.get(USER)).toBeNull();

    await service.handleWebhook(event({ event: 'activate', tier: 3 }));
    expect(store.lifetimeTiers.get(USER)).toBe('ultra');
  });

  it('moves the grant on upgrade and keeps it when the previous key is deactivated', async () => {
    await service.handleWebhook(event({ event: 'activate', tier: 1 }));
    await linkToUser(KEY_1);
    expect(store.lifetimeTiers.get(USER)).toBe('lite');

    await service.handleWebhook(
      event({ event: 'upgrade', license_key: KEY_2, prev_license_key: KEY_1, tier: 2 }),
    );
    expect(store.licenses.get(KEY_2)).toMatchObject({
      status: 'active',
      tier: 2,
      userId: USER,
      organizationId: 'org_1',
      prevLicenseKey: KEY_1,
    });
    expect(store.licenses.get(KEY_1)?.status).toBe('deactivated');
    expect(store.lifetimeTiers.get(USER)).toBe('pro');

    await service.handleWebhook(
      event({ event: 'deactivate', license_key: KEY_1, license_status: 'deactivated', tier: 1 }),
    );
    expect(store.licenses.get(KEY_1)?.status).toBe('deactivated');
    expect(store.licenses.get(KEY_2)?.status).toBe('active');
    expect(store.lifetimeTiers.get(USER)).toBe('pro');
  });

  it('keeps the new tier when the deactivate for the previous key lands before the upgrade', async () => {
    await service.handleWebhook(event({ event: 'activate', tier: 1 }));
    await linkToUser(KEY_1);

    await service.handleWebhook(event({ event: 'deactivate', license_key: KEY_1, tier: 1 }));
    expect(store.lifetimeTiers.get(USER)).toBeNull();

    await service.handleWebhook(
      event({ event: 'upgrade', license_key: KEY_2, prev_license_key: KEY_1, tier: 3 }),
    );
    expect(store.lifetimeTiers.get(USER)).toBe('ultra');
  });

  it('moves the grant down on downgrade', async () => {
    await service.handleWebhook(event({ event: 'activate', license_key: KEY_2, tier: 2 }));
    await linkToUser(KEY_2);

    await service.handleWebhook(
      event({ event: 'downgrade', license_key: KEY_3, prev_license_key: KEY_2, tier: 1 }),
    );
    expect(store.licenses.get(KEY_2)?.status).toBe('deactivated');
    expect(store.licenses.get(KEY_3)).toMatchObject({ status: 'active', tier: 1, userId: USER });
    expect(store.lifetimeTiers.get(USER)).toBe('lite');
  });

  it('removes the grant on deactivate and does not reactivate on a replayed activate', async () => {
    await service.handleWebhook(event({ event: 'activate', tier: 3 }));
    await linkToUser(KEY_1);
    expect(store.lifetimeTiers.get(USER)).toBe('ultra');

    await service.handleWebhook(event({ event: 'deactivate', license_status: 'active' }));
    expect(store.licenses.get(KEY_1)?.status).toBe('deactivated');
    expect(store.lifetimeTiers.get(USER)).toBeNull();

    await service.handleWebhook(event({ event: 'activate', tier: 3 }));
    expect(store.licenses.get(KEY_1)?.status).toBe('deactivated');
    expect(store.lifetimeTiers.get(USER)).toBeNull();
  });

  it('records add-on purchase, activate and migrate without changing the deal grant', async () => {
    await service.handleWebhook(event({ event: 'activate', tier: 1 }));
    await linkToUser(KEY_1);

    await service.handleWebhook(
      event({
        event: 'purchase',
        license_key: ADDON,
        parent_license_key: KEY_1,
        tier: 3,
        unit_quantity: 10,
      }),
    );
    await service.handleWebhook(
      event({ event: 'activate', license_key: ADDON, parent_license_key: KEY_1, tier: 3 }),
    );
    await service.handleWebhook(
      event({ event: 'migrate', license_key: ADDON, parent_license_key: KEY_2, tier: 3 }),
    );

    expect(store.licenses.get(ADDON)).toMatchObject({ parentLicenseKey: KEY_2, status: 'active' });
    expect(store.lifetimeTiers.get(USER)).toBe('lite');
    expect(store.events.map((record) => record.event)).toEqual([
      'activate',
      'purchase',
      'activate',
      'migrate',
    ]);
  });

  it('logs unknown events and leaves licenses alone', async () => {
    await service.handleWebhook(event({ event: 'refund' }));
    expect(store.events).toHaveLength(1);
    expect(store.licenses.size).toBe(0);
  });

  describe('claims', () => {
    it('stores only a hash of the claim token and links once', async () => {
      const token = await service.startClaim(KEY_1);
      const license = store.licenses.get(KEY_1);
      expect(license?.claimTokenHash).toBe(hashClaimToken(token));
      expect(license?.claimTokenHash).not.toBe(token);
      await expect(service.findClaim(token)).resolves.toMatchObject({ licenseKey: KEY_1 });

      await service.completeClaim(token, { id: USER, activeOrganizationId: null });
      expect(store.licenses.get(KEY_1)).toMatchObject({ userId: USER, claimTokenHash: null });
      await expect(
        service.completeClaim(token, { id: USER, activeOrganizationId: null }),
      ).resolves.toEqual({
        outcome: 'invalid',
      });
    });

    it('rejects an expired claim', async () => {
      const startedAt = new Date('2026-01-01T00:00:00Z');
      const token = await service.startClaim(KEY_1, startedAt);
      const later = new Date(startedAt.getTime() + 31 * 60 * 1000);
      await expect(service.findClaim(token, later)).resolves.toBeNull();
      await expect(
        service.completeClaim(token, { id: USER, activeOrganizationId: null }, later),
      ).resolves.toEqual({ outcome: 'invalid' });
    });

    it('refuses to move a license that another account already holds', async () => {
      await linkToUser(KEY_1);
      const token = await service.startClaim(KEY_1);
      await expect(
        service.completeClaim(token, { id: 'user_2', activeOrganizationId: null }),
      ).resolves.toEqual({ outcome: 'taken' });
      expect(store.licenses.get(KEY_1)?.userId).toBe(USER);
    });
  });
});
