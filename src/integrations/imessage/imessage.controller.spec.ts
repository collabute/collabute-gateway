import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BadRequestException, type CanActivate, type INestApplication } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ZodError } from 'zod';
import { EntitlementService } from '@/commerce/billing/entitlement.service';
import { PUBLIC_KEY } from '@/core/common/decorators/public.decorator';
import { AuthGuard } from '@/core/common/guards/auth.guard';
import { ConfigService } from '@/core/config/config.service';
import { GatewayController } from '@/edge/gateway/gateway.controller';
import { PremiumIntegrationGuard } from '@/edge/gateway/integration-access';
import { BACKEND_PROXY } from '@/edge/proxy/interfaces/backend-proxy.interface';
import { ROUTE_REGISTRY } from '@/edge/routing/interfaces/route-registry.interface';
import { StaticRouteRegistryService } from '@/edge/routing/services/static-route-registry.service';
import { Permission } from '@/identity/permissions/permissions.constants';
import { PERMISSIONS_KEY } from '@/identity/permissions/permissions.guard';
import { PermissionsService } from '@/identity/permissions/permissions.service';
import { SessionExtractionService } from '@/identity/session/services/session-extraction.service';
import { SessionResolverService } from '@/identity/session/services/session-resolver.service';
import type { RequestUser } from '@/identity/session/types';
import { ImessageController } from './imessage.controller';
import { ImessageService } from './imessage.service';

const INTERNAL_KEY = 'internal-service-key-0123456789abcdef';

const configService = {
  get: jest.fn((key: string) => (key === 'INTERNAL_SERVICE_KEY' ? INTERNAL_KEY : undefined)),
};

const user = {
  activeOrganizationId: 'org_1',
  id: 'user_1',
  membership: { role: 'member' },
} as unknown as RequestUser;

describe('ImessageController permissions', () => {
  const reflector = new Reflector();

  // iMessage is a personal per-user feature: every route only touches the
  // requesting user's own connection, so none may demand the org-admin
  // integration permissions (connect/configure/disconnect).
  it.each([
    ['getStatus', Permission.INTEGRATION_VIEW],
    ['createSetupCode', Permission.INTEGRATION_VIEW],
    ['updateSettings', Permission.INTEGRATION_VIEW],
    ['disable', Permission.INTEGRATION_VIEW],
  ] as const)('requires the correct permission for %s', (method, permission) => {
    expect(reflector.get(PERMISSIONS_KEY, ImessageController.prototype[method])).toEqual([
      permission,
    ]);
  });

  it('applies the premium integration gate to every route', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, ImessageController)).toEqual([
      PremiumIntegrationGuard,
    ]);
    expect(reflector.get('premium_integration', ImessageController)).toEqual({
      displayName: 'iMessage',
      integrationType: 'imessage',
    });
  });
});

describe('ImessageController', () => {
  const service = {
    createSetupCode: jest.fn().mockResolvedValue({ code: 'IMSG-ABC-234' }),
    disableForUser: jest.fn().mockResolvedValue({ status: 'disabled' }),
    getStatusForUser: jest.fn().mockResolvedValue({ status: 'active' }),
    updateSettings: jest.fn().mockResolvedValue({ status: 'active' }),
  };
  const controller = new ImessageController(service as unknown as ImessageService);

  beforeEach(() => jest.clearAllMocks());

  it('passes the active organization and user to the service', async () => {
    await controller.getStatus(user);
    await controller.createSetupCode(user);
    await controller.disable(user);

    const context = { organizationId: 'org_1', userId: 'user_1' };
    expect(service.getStatusForUser).toHaveBeenCalledWith(context);
    expect(service.createSetupCode).toHaveBeenCalledWith(context);
    expect(service.disableForUser).toHaveBeenCalledWith(context);
  });

  it('validates and forwards settings updates', async () => {
    await controller.updateSettings(user, { followUpsEnabled: false, tone: 'concise' });

    expect(service.updateSettings).toHaveBeenCalledWith(
      { organizationId: 'org_1', userId: 'user_1' },
      { followUpsEnabled: false, tone: 'concise' },
    );
  });

  it('rejects an empty settings update', async () => {
    await expect(controller.updateSettings(user, {})).rejects.toThrow(
      new BadRequestException('At least one setting is required'),
    );
    expect(service.updateSettings).not.toHaveBeenCalled();
  });

  it('rejects unknown or malformed settings', async () => {
    await expect(
      controller.updateSettings(user, { quietHoursStart: '6pm' } as never),
    ).rejects.toBeInstanceOf(ZodError);
    await expect(
      controller.updateSettings(user, { somethingElse: true } as never),
    ).rejects.toBeInstanceOf(ZodError);
    expect(service.updateSettings).not.toHaveBeenCalled();
  });
});

describe('ImessageController routing ahead of the catch-all proxy', () => {
  let app: INestApplication;
  let baseUrl: string;
  const backendProxy = { proxyRequest: jest.fn() };
  const service = {
    getStatusForUser: jest.fn().mockResolvedValue({ status: 'active' }),
  };
  const entitlementService = {
    getEntitlement: jest.fn().mockResolvedValue({
      gates: { canUsePremiumIntegrations: true },
    }),
  };
  const permissionsService = { canUseIntegration: jest.fn().mockResolvedValue(true) };

  beforeAll(async () => {
    // Stands in for the global AuthGuard: attach the signed-in user.
    const attachUser: CanActivate = {
      canActivate: (context) => {
        context.switchToHttp().getRequest().user = user;
        return true;
      },
    };

    // Same order as AppModule: ImessageModule's controllers before the
    // GatewayModule catch-all.
    const moduleRef = await Test.createTestingModule({
      controllers: [ImessageController, GatewayController],
      providers: [
        { provide: APP_GUARD, useValue: attachUser },
        { provide: ImessageService, useValue: service },
        { provide: EntitlementService, useValue: entitlementService },
        { provide: PermissionsService, useValue: permissionsService },
        { provide: BACKEND_PROXY, useValue: backendProxy },
        { provide: ConfigService, useValue: configService },
      ],
    }).compile();

    app = moduleRef.createNestApplication({ logger: false });
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterAll(async () => {
    await app.close();
  });

  it('serves /api/imessage/status from the gateway, gated, without proxying', async () => {
    const response = await fetch(`${baseUrl}/api/imessage/status`);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: 'active' });
    expect(entitlementService.getEntitlement).toHaveBeenCalledWith('org_1');
    expect(permissionsService.canUseIntegration).toHaveBeenCalledWith(
      { organizationId: 'org_1', role: 'member', userId: 'user_1' },
      'imessage',
    );
    expect(backendProxy.proxyRequest).not.toHaveBeenCalled();
  });

  it('returns 403 without proxying when the plan has no premium integrations', async () => {
    entitlementService.getEntitlement.mockResolvedValueOnce({
      gates: { canUsePremiumIntegrations: false, reason: 'TEAMS_PLAN_REQUIRED' },
    });

    const response = await fetch(`${baseUrl}/api/imessage/status`);

    expect(response.status).toBe(403);
    expect(backendProxy.proxyRequest).not.toHaveBeenCalled();
  });

  it('still applies the plan gate when x-internal-key is wrong', async () => {
    entitlementService.getEntitlement.mockResolvedValueOnce({
      gates: { canUsePremiumIntegrations: false, reason: 'TEAMS_PLAN_REQUIRED' },
    });

    const response = await fetch(`${baseUrl}/api/imessage/status`, {
      headers: { 'x-internal-key': 'x' },
    });

    expect(response.status).toBe(403);
    expect(service.getStatusForUser).not.toHaveBeenCalled();
  });

  it.each([
    ['GET', '/api/imessage'],
    ['DELETE', '/api/imessage/status'],
    ['GET', '/api/imessage/setup-code'],
    ['POST', '/api/imessage/nope'],
  ])('returns 404 for %s %s without proxying', async (method, path) => {
    const response = await fetch(`${baseUrl}${path}`, { method });

    expect(response.status).toBe(404);
    expect(backendProxy.proxyRequest).not.toHaveBeenCalled();
  });
});

describe('ImessageController authentication', () => {
  const reflector = new Reflector();

  it.each(['getStatus', 'createSetupCode', 'updateSettings', 'disable'] as const)(
    'is not @Public on %s',
    (method) => {
      expect(
        reflector.getAllAndOverride(PUBLIC_KEY, [
          ImessageController.prototype[method],
          ImessageController,
        ]),
      ).toBeUndefined();
    },
  );

  describe('behind the real AuthGuard', () => {
    let app: INestApplication;
    let baseUrl: string;
    const service = { getStatusForUser: jest.fn() };
    const backendProxy = { proxyRequest: jest.fn() };
    const sessionResolver = { resolveUser: jest.fn().mockResolvedValue(null) };

    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({
        controllers: [ImessageController, GatewayController],
        providers: [
          { provide: APP_GUARD, useClass: AuthGuard },
          { provide: ROUTE_REGISTRY, useClass: StaticRouteRegistryService },
          { provide: ConfigService, useValue: configService },
          {
            provide: SessionExtractionService,
            useValue: {
              extractSessionTokenWithSource: jest.fn(
                (request: { headers: Record<string, string> }) =>
                  request.headers.authorization
                    ? { source: 'header', token: request.headers.authorization }
                    : null,
              ),
            },
          },
          { provide: SessionResolverService, useValue: sessionResolver },
          { provide: ImessageService, useValue: service },
          { provide: EntitlementService, useValue: { getEntitlement: jest.fn() } },
          { provide: PermissionsService, useValue: { canUseIntegration: jest.fn() } },
          { provide: BACKEND_PROXY, useValue: backendProxy },
        ],
      }).compile();

      app = moduleRef.createNestApplication({ logger: false });
      await app.listen(0, '127.0.0.1');
      baseUrl = await app.getUrl();
    });

    afterAll(async () => {
      await app.close();
    });

    it.each([
      ['GET', '/api/imessage/status'],
      ['POST', '/api/imessage/setup-code'],
      ['PATCH', '/api/imessage/settings'],
      ['POST', '/api/imessage/disable'],
    ])('rejects %s %s without a session', async (method, path) => {
      const response = await fetch(`${baseUrl}${path}`, { method });

      expect(response.status).toBe(401);
      expect(service.getStatusForUser).not.toHaveBeenCalled();
      expect(backendProxy.proxyRequest).not.toHaveBeenCalled();
    });

    it('rejects an invalid session', async () => {
      const response = await fetch(`${baseUrl}/api/imessage/status`, {
        headers: { authorization: 'Bearer expired' },
      });

      expect(response.status).toBe(401);
      expect(sessionResolver.resolveUser).toHaveBeenCalledWith('Bearer expired');
      expect(service.getStatusForUser).not.toHaveBeenCalled();
    });

    it('does not accept a wrong internal key in place of a session', async () => {
      const response = await fetch(`${baseUrl}/api/imessage/status`, {
        headers: { 'x-internal-key': 'x', 'x-organization-id': 'org_1', 'x-user-id': 'user_1' },
      });

      expect(response.status).toBe(401);
      expect(service.getStatusForUser).not.toHaveBeenCalled();
    });
  });
});

describe('AppModule order', () => {
  it('registers ImessageModule before the GatewayModule catch-all', () => {
    // Reading the source keeps this check from booting every module.
    const source = readFileSync(join(__dirname, '../../app.module.ts'), 'utf8');
    const imports = source.slice(source.indexOf('imports: ['));

    expect(imports.indexOf('ImessageModule,')).toBeGreaterThan(-1);
    expect(imports.indexOf('ImessageModule,')).toBeLessThan(imports.indexOf('GatewayModule,'));
  });
});
