import { ForbiddenException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { GatewayController } from './gateway.controller';
import type { IBackendProxy } from '@/edge/proxy/interfaces/backend-proxy.interface';
import type { PermissionsService } from '@/identity/permissions/permissions.service';
import type { EntitlementService } from '@/commerce/billing/entitlement.service';

function entitlement(
  gates: Partial<Awaited<ReturnType<EntitlementService['getEntitlement']>>['gates']>,
) {
  return {
    gates: {
      canUsePremiumIntegrations: true,
      canRecord: true,
      canUseAI: true,
      ...gates,
    },
  } as Awaited<ReturnType<EntitlementService['getEntitlement']>>;
}

function request(method: string, path: string): Request {
  return {
    headers: {},
    method,
    path,
    user: {
      id: 'user_1',
      email: 'user@example.com',
      name: 'User One',
      activeOrganizationId: 'org_1',
      membership: { role: 'member' },
      permissions: [],
    },
  } as unknown as Request;
}

function response(statusCode = 200): Response {
  return { statusCode } as Response;
}

describe('GatewayController subscription enforcement', () => {
  let backendProxy: jest.Mocked<IBackendProxy>;
  let permissionsService: jest.Mocked<PermissionsService>;
  let entitlementService: jest.Mocked<EntitlementService>;
  let controller: GatewayController;

  beforeEach(() => {
    backendProxy = {
      proxyRequest: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<IBackendProxy>;
    permissionsService = {
      canUseIntegration: jest.fn().mockResolvedValue(true),
    } as unknown as jest.Mocked<PermissionsService>;
    entitlementService = {
      getEntitlement: jest.fn().mockResolvedValue(entitlement({})),
      incrementMeetingsUsed: jest.fn().mockResolvedValue(undefined),
      incrementAiActionsUsed: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<EntitlementService>;

    controller = new GatewayController(backendProxy, permissionsService, entitlementService);
  });

  it('treats task suggestions as a premium route', async () => {
    entitlementService.getEntitlement.mockResolvedValueOnce(
      entitlement({ canUsePremiumIntegrations: false, reason: 'TEAMS_PLAN_REQUIRED' }),
    );

    await expect(
      controller.handleRequest(request('GET', '/api/suggestions'), response()),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(backendProxy.proxyRequest).not.toHaveBeenCalled();
  });

  it('treats Microsoft Teams as a premium route', async () => {
    entitlementService.getEntitlement.mockResolvedValueOnce(
      entitlement({ canUsePremiumIntegrations: false, reason: 'TEAMS_PLAN_REQUIRED' }),
    );

    await expect(
      controller.handleRequest(request('GET', '/api/teams/status'), response()),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(backendProxy.proxyRequest).not.toHaveBeenCalled();
  });

  it('treats iMessage Agent as a premium route', async () => {
    entitlementService.getEntitlement.mockResolvedValueOnce(
      entitlement({ canUsePremiumIntegrations: false, reason: 'TEAMS_PLAN_REQUIRED' }),
    );

    await expect(
      controller.handleRequest(request('GET', '/api/imessage/status'), response()),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(backendProxy.proxyRequest).not.toHaveBeenCalled();
  });

  it('checks Microsoft Teams integration access before proxying', async () => {
    permissionsService.canUseIntegration.mockResolvedValueOnce(false);

    await expect(
      controller.handleRequest(request('GET', '/api/teams/status'), response()),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(permissionsService.canUseIntegration).toHaveBeenCalledWith(
      {
        userId: 'user_1',
        organizationId: 'org_1',
        role: 'member',
      },
      'microsoft_teams',
    );
    expect(backendProxy.proxyRequest).not.toHaveBeenCalled();
  });

  it('checks iMessage integration access before proxying', async () => {
    permissionsService.canUseIntegration.mockResolvedValueOnce(false);

    await expect(
      controller.handleRequest(request('PATCH', '/api/imessage/settings'), response()),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(permissionsService.canUseIntegration).toHaveBeenCalledWith(
      {
        userId: 'user_1',
        organizationId: 'org_1',
        role: 'member',
      },
      'imessage',
    );
    expect(backendProxy.proxyRequest).not.toHaveBeenCalled();
  });

  it('blocks suggestion generation when AI usage is not allowed', async () => {
    entitlementService.getEntitlement.mockResolvedValueOnce(
      entitlement({ canUseAI: false, reason: 'FREE_QUOTA_EXCEEDED' }),
    );

    await expect(
      controller.handleRequest(request('POST', '/api/suggestions/generate'), response()),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(backendProxy.proxyRequest).not.toHaveBeenCalled();
  });

  it.each([
    ['GET', '/api/meetings'],
    ['GET', '/api/meetings/meeting_1/dashboard'],
    ['GET', '/api/inbox'],
  ])('does not resolve entitlement for ungated read %s %s', async (method, path) => {
    await controller.handleRequest(request(method, path), response());

    expect(entitlementService.getEntitlement).not.toHaveBeenCalled();
    expect(backendProxy.proxyRequest).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['POST', '/api/suggestions/generate'],
    ['PATCH', '/api/suggestions/sug_1/modify'],
    ['PATCH', '/api/suggestions/sug_1'],
  ])('increments AI usage after successful %s %s', async (method, path) => {
    await controller.handleRequest(request(method, path), response());

    expect(backendProxy.proxyRequest).toHaveBeenCalledTimes(1);
    expect(entitlementService.incrementAiActionsUsed).toHaveBeenCalledWith('org_1');
  });
});
