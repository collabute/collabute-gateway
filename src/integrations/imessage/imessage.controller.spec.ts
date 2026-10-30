import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BadRequestException, type CanActivate, type INestApplication } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ZodError } from 'zod';
import { EntitlementService } from '@/commerce/billing/entitlement.service';
import { GatewayController } from '@/edge/gateway/gateway.controller';
import { PremiumIntegrationGuard } from '@/edge/gateway/integration-access';
import { BACKEND_PROXY } from '@/edge/proxy/interfaces/backend-proxy.interface';
import { Permission } from '@/identity/permissions/permissions.constants';
import { PERMISSIONS_KEY } from '@/identity/permissions/permissions.guard';
import { PermissionsService } from '@/identity/permissions/permissions.service';
import type { RequestUser } from '@/identity/session/types';
import { ImessageController } from './imessage.controller';
import { ImessageService } from './imessage.service';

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
      ],
    }).compile();

    app = moduleRef.createNestApplication({ logger: false });
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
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
