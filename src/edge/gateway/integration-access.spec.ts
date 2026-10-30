import { ForbiddenException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { EntitlementService } from '@/commerce/billing/entitlement.service';
import type { ConfigService } from '@/core/config/config.service';
import { IntegrationType } from '@/identity/permissions/permissions.constants';
import type { PermissionsService } from '@/identity/permissions/permissions.service';
import {
  hasInternalAuthHeader,
  isSubscriptionEnforcementDisabled,
  isValidInternalKey,
  premiumIntegrationForbidden,
  PremiumIntegrationGuard,
  RequirePremiumIntegration,
} from './integration-access';

@RequirePremiumIntegration(IntegrationType.IMESSAGE, 'iMessage')
class GatedController {
  handler(): void {}
}

const INTERNAL_KEY = 'internal-service-key-0123456789abcdef';

class UngatedController {
  handler(): void {}
}

function createContext(
  controller: typeof GatedController | typeof UngatedController,
  request: Record<string, unknown>,
): ExecutionContext {
  return {
    getClass: () => controller,
    getHandler: () => controller.prototype.handler,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

function createRequest(
  overrides: { headers?: Record<string, string>; user?: Record<string, unknown> | null } = {},
) {
  return {
    headers: overrides.headers ?? {},
    user:
      overrides.user === null
        ? undefined
        : {
            activeOrganizationId: 'org_1',
            id: 'user_1',
            membership: { role: 'member' },
            ...overrides.user,
          },
  };
}

describe('PremiumIntegrationGuard', () => {
  let entitlementService: jest.Mocked<Pick<EntitlementService, 'getEntitlement'>>;
  let permissionsService: jest.Mocked<Pick<PermissionsService, 'canUseIntegration'>>;
  let guard: PremiumIntegrationGuard;
  let internalServiceKey: string | undefined;
  const previousEnforcement = process.env.DISABLE_SUBSCRIPTION_ENFORCEMENT;

  beforeEach(() => {
    delete process.env.DISABLE_SUBSCRIPTION_ENFORCEMENT;
    entitlementService = {
      getEntitlement: jest.fn().mockResolvedValue({
        gates: { canUsePremiumIntegrations: true },
      }),
    } as never;
    permissionsService = { canUseIntegration: jest.fn().mockResolvedValue(true) } as never;
    internalServiceKey = INTERNAL_KEY;
    const configService = {
      get: jest.fn((key: string) =>
        key === 'INTERNAL_SERVICE_KEY' ? internalServiceKey : undefined,
      ),
    } as unknown as ConfigService;
    guard = new PremiumIntegrationGuard(
      new Reflector(),
      entitlementService as unknown as EntitlementService,
      permissionsService as unknown as PermissionsService,
      configService,
    );
  });

  afterAll(() => {
    if (previousEnforcement === undefined) delete process.env.DISABLE_SUBSCRIPTION_ENFORCEMENT;
    else process.env.DISABLE_SUBSCRIPTION_ENFORCEMENT = previousEnforcement;
  });

  it('allows a paid workspace whose role may use the integration', async () => {
    await expect(guard.canActivate(createContext(GatedController, createRequest()))).resolves.toBe(
      true,
    );

    expect(entitlementService.getEntitlement).toHaveBeenCalledWith('org_1');
    expect(permissionsService.canUseIntegration).toHaveBeenCalledWith(
      { organizationId: 'org_1', role: 'member', userId: 'user_1' },
      'imessage',
    );
  });

  it('treats iMessage Agent as a premium route', async () => {
    entitlementService.getEntitlement.mockResolvedValueOnce({
      gates: { canUsePremiumIntegrations: false, reason: 'TEAMS_PLAN_REQUIRED' },
    } as never);

    const result = guard.canActivate(createContext(GatedController, createRequest()));

    await expect(result).rejects.toBeInstanceOf(ForbiddenException);
    await expect(result).rejects.toMatchObject({
      response: {
        code: 'TEAMS_PLAN_REQUIRED',
        message: 'This feature requires a paid plan. Upgrade to Teams to continue.',
      },
    });
    expect(permissionsService.canUseIntegration).not.toHaveBeenCalled();
  });

  it('uses the past-due message when billing is past due', async () => {
    entitlementService.getEntitlement.mockResolvedValueOnce({
      gates: { canUsePremiumIntegrations: false, reason: 'PAST_DUE' },
    } as never);

    await expect(
      guard.canActivate(createContext(GatedController, createRequest())),
    ).rejects.toMatchObject({
      response: {
        code: 'PAST_DUE',
        message:
          'Your workspace billing is past due. Update payment to keep using premium integrations.',
      },
    });
  });

  it('checks iMessage integration access', async () => {
    permissionsService.canUseIntegration.mockResolvedValueOnce(false);

    await expect(
      guard.canActivate(
        createContext(GatedController, createRequest({ user: { membership: { role: 'admin' } } })),
      ),
    ).rejects.toThrow(new ForbiddenException('You do not have access to the iMessage integration'));

    expect(permissionsService.canUseIntegration).toHaveBeenCalledWith(
      { organizationId: 'org_1', role: 'admin', userId: 'user_1' },
      'imessage',
    );
  });

  it('skips the plan check for internal-key calls but still checks integration access', async () => {
    await guard.canActivate(
      createContext(
        GatedController,
        createRequest({ headers: { 'x-internal-key': INTERNAL_KEY } }),
      ),
    );

    expect(entitlementService.getEntitlement).not.toHaveBeenCalled();
    expect(permissionsService.canUseIntegration).toHaveBeenCalled();
  });

  it.each([
    ['a short wrong key', 'x'],
    ['a same-length wrong key', 'x'.repeat(INTERNAL_KEY.length)],
    ['a longer key', `${INTERNAL_KEY}0`],
  ])('still gates a free workspace that sends %s', async (_label, key) => {
    entitlementService.getEntitlement.mockResolvedValueOnce({
      gates: { canUsePremiumIntegrations: false, reason: 'TEAMS_PLAN_REQUIRED' },
    } as never);

    await expect(
      guard.canActivate(
        createContext(GatedController, createRequest({ headers: { 'x-internal-key': key } })),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(entitlementService.getEntitlement).toHaveBeenCalledWith('org_1');
  });

  it('still gates when INTERNAL_SERVICE_KEY is unset', async () => {
    internalServiceKey = undefined;
    entitlementService.getEntitlement.mockResolvedValueOnce({
      gates: { canUsePremiumIntegrations: false, reason: 'TEAMS_PLAN_REQUIRED' },
    } as never);

    await expect(
      guard.canActivate(
        createContext(
          GatedController,
          createRequest({ headers: { 'x-internal-key': INTERNAL_KEY } }),
        ),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('only trusts x-internal-key when both internal headers are sent with different values', async () => {
    entitlementService.getEntitlement.mockResolvedValue({
      gates: { canUsePremiumIntegrations: false, reason: 'TEAMS_PLAN_REQUIRED' },
    } as never);

    await expect(
      guard.canActivate(
        createContext(
          GatedController,
          createRequest({
            headers: { 'x-internal-key': 'x', 'x-internal-service-key': INTERNAL_KEY },
          }),
        ),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    await expect(
      guard.canActivate(
        createContext(
          GatedController,
          createRequest({
            headers: { 'x-internal-key': INTERNAL_KEY, 'x-internal-service-key': 'x' },
          }),
        ),
      ),
    ).resolves.toBe(true);
  });

  it('skips the plan check when subscription enforcement is disabled', async () => {
    process.env.DISABLE_SUBSCRIPTION_ENFORCEMENT = 'true';

    await guard.canActivate(createContext(GatedController, createRequest()));

    expect(entitlementService.getEntitlement).not.toHaveBeenCalled();
    expect(permissionsService.canUseIntegration).toHaveBeenCalled();
  });

  it('defaults the role to member, as the proxy does', async () => {
    await guard.canActivate(
      createContext(GatedController, createRequest({ user: { membership: null } })),
    );

    expect(permissionsService.canUseIntegration).toHaveBeenCalledWith(
      { organizationId: 'org_1', role: 'member', userId: 'user_1' },
      'imessage',
    );
  });

  it('leaves requests without a user or an active organization to the handler', async () => {
    await expect(
      guard.canActivate(createContext(GatedController, createRequest({ user: null }))),
    ).resolves.toBe(true);
    await expect(
      guard.canActivate(
        createContext(GatedController, createRequest({ user: { activeOrganizationId: null } })),
      ),
    ).resolves.toBe(true);

    expect(entitlementService.getEntitlement).not.toHaveBeenCalled();
    expect(permissionsService.canUseIntegration).not.toHaveBeenCalled();
  });

  it('does nothing on routes without the decorator', async () => {
    await expect(
      guard.canActivate(createContext(UngatedController, createRequest())),
    ).resolves.toBe(true);

    expect(entitlementService.getEntitlement).not.toHaveBeenCalled();
  });
});

describe('integration-access helpers', () => {
  const previous = process.env.DISABLE_SUBSCRIPTION_ENFORCEMENT;

  afterEach(() => {
    if (previous === undefined) delete process.env.DISABLE_SUBSCRIPTION_ENFORCEMENT;
    else process.env.DISABLE_SUBSCRIPTION_ENFORCEMENT = previous;
  });

  it.each([
    [undefined, false],
    ['', false],
    ['0', false],
    ['false', false],
    ['1', true],
    [' TRUE ', true],
    ['yes', true],
    ['on', true],
  ])('reads DISABLE_SUBSCRIPTION_ENFORCEMENT=%j as %s', (value, expected) => {
    if (value === undefined) delete process.env.DISABLE_SUBSCRIPTION_ENFORCEMENT;
    else process.env.DISABLE_SUBSCRIPTION_ENFORCEMENT = value;

    expect(isSubscriptionEnforcementDisabled()).toBe(expected);
  });

  it.each([
    ['matching key', INTERNAL_KEY, INTERNAL_KEY, true],
    ['wrong key of the same length', 'x'.repeat(INTERNAL_KEY.length), INTERNAL_KEY, false],
    ['shorter key', INTERNAL_KEY.slice(0, -1), INTERNAL_KEY, false],
    ['longer key', `${INTERNAL_KEY}0`, INTERNAL_KEY, false],
    ['any key with INTERNAL_SERVICE_KEY unset', INTERNAL_KEY, undefined, false],
    ['empty key with INTERNAL_SERVICE_KEY empty', '', '', false],
    ['missing header', undefined, INTERNAL_KEY, false],
    ['repeated header', [INTERNAL_KEY, INTERNAL_KEY], INTERNAL_KEY, false],
  ])('isValidInternalKey: %s', (_label, provided, expected, result) => {
    expect(isValidInternalKey(provided, expected)).toBe(result);
  });

  it('hasInternalAuthHeader reads only x-internal-key', () => {
    const request = (headers: Record<string, string>) => ({ headers }) as never;

    expect(hasInternalAuthHeader(request({ 'x-internal-key': INTERNAL_KEY }), INTERNAL_KEY)).toBe(
      true,
    );
    expect(hasInternalAuthHeader(request({ 'x-internal-key': 'x' }), INTERNAL_KEY)).toBe(false);
    expect(
      hasInternalAuthHeader(request({ 'x-internal-service-key': INTERNAL_KEY }), INTERNAL_KEY),
    ).toBe(false);
  });

  it('falls back to the generic premium code', () => {
    expect(premiumIntegrationForbidden(undefined).getResponse()).toEqual({
      code: 'PREMIUM_FEATURE_REQUIRES_PAID_PLAN',
      message: 'This feature requires a paid plan. Upgrade to Teams to continue.',
    });
  });
});
