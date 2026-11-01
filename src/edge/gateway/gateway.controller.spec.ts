import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { GatewayController } from './gateway.controller';
import type { IBackendProxy } from '@/edge/proxy/interfaces/backend-proxy.interface';
import type { PermissionsService } from '@/identity/permissions/permissions.service';
import type { EntitlementService } from '@/commerce/billing/entitlement.service';
import type { ConfigService } from '@/core/config/config.service';

const INTERNAL_KEY = 'internal-service-key-0123456789abcdef';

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

function request(method: string, path: string, headers: Record<string, string> = {}): Request {
  return {
    headers,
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
  let internalServiceKey: string | undefined;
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

    internalServiceKey = INTERNAL_KEY;
    const configService = {
      get: jest.fn((key: string) =>
        key === 'INTERNAL_SERVICE_KEY' ? internalServiceKey : undefined,
      ),
    } as unknown as ConfigService;

    controller = new GatewayController(
      backendProxy,
      permissionsService,
      entitlementService,
      configService,
    );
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

  it.each([
    ['GET', '/api/imessage'],
    ['DELETE', '/api/imessage/status'],
    ['GET', '/api/imessage/unknown'],
    // Retired meeting bot (Recall notetaker) API and webhook.
    ['GET', '/api/meeting-capture'],
    ['GET', '/api/meeting-capture/policy'],
    ['PUT', '/api/meeting-capture/policy/organization'],
    ['GET', '/api/meeting-capture/readiness'],
    ['POST', '/api/meeting-capture/consent/accept'],
    ['GET', '/api/meeting-capture/upcoming'],
    ['POST', '/api/meeting-capture/manual'],
    ['POST', '/api/meeting-capture/browser'],
    ['POST', '/api/meeting-capture/browser/speaker-observations'],
    ['GET', '/api/meeting-capture/commands/cmd_1'],
    ['GET', '/api/meeting-capture/capture_1'],
    ['POST', '/api/meeting-capture/capture_1/retry'],
    ['GET', '/api/Meeting-Capture/capture_1/notes'],
    ['POST', '/api/capture/webhooks/recall'],
  ])('returns 404 for %s %s instead of forwarding it', async (method, path) => {
    await expect(
      controller.handleRequest(request(method, path), response()),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(backendProxy.proxyRequest).not.toHaveBeenCalled();
  });

  it.each([
    '/api/meeting-capture/browser/speaker-sessions/resolve',
    '/api/meeting-capture/browser/speaker-sessions/session_1/bind',
  ])('still proxies desktop speaker-session %s', async (path) => {
    await controller.handleRequest(request('POST', path), response());

    expect(backendProxy.proxyRequest).toHaveBeenCalledTimes(1);
  });

  it.each(['/api/linear/teams', '/api/linear/team-members', '/api/linear/sync-users'])(
    'checks Linear integration access before proxying %s',
    async (path) => {
      permissionsService.canUseIntegration.mockResolvedValueOnce(false);

      await expect(controller.handleRequest(request('GET', path), response())).rejects.toThrow(
        new ForbiddenException('You do not have access to the Linear integration'),
      );

      expect(permissionsService.canUseIntegration).toHaveBeenCalledWith(
        { userId: 'user_1', organizationId: 'org_1', role: 'member' },
        'linear',
      );
      expect(backendProxy.proxyRequest).not.toHaveBeenCalled();
    },
  );

  it('proxies Linear routes once integration access is allowed', async () => {
    await controller.handleRequest(request('GET', '/api/linear/teams'), response());

    expect(permissionsService.canUseIntegration).toHaveBeenCalledWith(
      { userId: 'user_1', organizationId: 'org_1', role: 'member' },
      'linear',
    );
    expect(backendProxy.proxyRequest).toHaveBeenCalledTimes(1);
  });

  it('does not run the Linear integration check on other Linear routes', async () => {
    await controller.handleRequest(request('GET', '/api/linear/status'), response());

    expect(permissionsService.canUseIntegration).not.toHaveBeenCalled();
    expect(backendProxy.proxyRequest).toHaveBeenCalledTimes(1);
  });

  it.each(['/api/slack', '/api/slack/channels'])(
    'checks Slack integration access before proxying %s',
    async (path) => {
      permissionsService.canUseIntegration.mockResolvedValueOnce(false);

      await expect(controller.handleRequest(request('GET', path), response())).rejects.toThrow(
        new ForbiddenException('You do not have access to the Slack integration'),
      );

      expect(permissionsService.canUseIntegration).toHaveBeenCalledWith(
        { userId: 'user_1', organizationId: 'org_1', role: 'member' },
        'slack',
      );
      expect(backendProxy.proxyRequest).not.toHaveBeenCalled();
    },
  );

  it('uses the member role when checking Slack access for a user without a membership', async () => {
    const req = request('GET', '/api/slack/channels');
    (req.user as { membership?: unknown }).membership = undefined;

    await controller.handleRequest(req, response());

    expect(permissionsService.canUseIntegration).toHaveBeenCalledWith(
      { userId: 'user_1', organizationId: 'org_1', role: 'member' },
      'slack',
    );
    expect(backendProxy.proxyRequest).toHaveBeenCalledTimes(1);
  });

  it('does not treat /api/slackbot as a Slack route', async () => {
    await controller.handleRequest(request('GET', '/api/slackbot'), response());

    expect(permissionsService.canUseIntegration).not.toHaveBeenCalled();
  });

  describe('x-internal-key', () => {
    const freePlan = entitlement({
      canUsePremiumIntegrations: false,
      canRecord: false,
      canUseAI: false,
      reason: 'FREE_QUOTA_EXCEEDED',
    });
    const gatedRequests: Array<[string, string, string]> = [
      ['premium', 'GET', '/api/linear/issues'],
      ['recording', 'POST', '/api/meetings'],
      ['AI', 'POST', '/api/chat/stream'],
    ];

    beforeEach(() => {
      entitlementService.getEntitlement.mockResolvedValue(freePlan);
    });

    it.each(gatedRequests)(
      'still gates a free user on a %s path when the key is wrong',
      async (_kind, method, path) => {
        await expect(
          controller.handleRequest(request(method, path, { 'x-internal-key': 'x' }), response()),
        ).rejects.toBeInstanceOf(ForbiddenException);

        expect(entitlementService.getEntitlement).toHaveBeenCalledWith('org_1');
        expect(backendProxy.proxyRequest).not.toHaveBeenCalled();
      },
    );

    it.each(gatedRequests)(
      'still gates a %s path when the wrong key has the same length as the real one',
      async (_kind, method, path) => {
        const sameLength = 'x'.repeat(INTERNAL_KEY.length);

        await expect(
          controller.handleRequest(
            request(method, path, { 'x-internal-key': sameLength }),
            response(),
          ),
        ).rejects.toBeInstanceOf(ForbiddenException);
        expect(backendProxy.proxyRequest).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['shorter', INTERNAL_KEY.slice(0, -1)],
      ['longer', `${INTERNAL_KEY}0`],
    ])('still gates when the key is a %s prefix/extension of the real one', async (_l, key) => {
      await expect(
        controller.handleRequest(
          request('GET', '/api/linear/issues', { 'x-internal-key': key }),
          response(),
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(backendProxy.proxyRequest).not.toHaveBeenCalled();
    });

    it('does not trust x-internal-service-key for the plan check', async () => {
      await expect(
        controller.handleRequest(
          request('POST', '/api/chat/stream', { 'x-internal-service-key': INTERNAL_KEY }),
          response(),
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(backendProxy.proxyRequest).not.toHaveBeenCalled();
    });

    it('still gates when x-internal-service-key is right but x-internal-key is wrong', async () => {
      await expect(
        controller.handleRequest(
          request('POST', '/api/meetings', {
            'x-internal-key': 'x',
            'x-internal-service-key': INTERNAL_KEY,
          }),
          response(),
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(backendProxy.proxyRequest).not.toHaveBeenCalled();
    });

    it.each(gatedRequests)(
      'skips the plan check on a %s path with the correct key',
      async (_kind, method, path) => {
        await controller.handleRequest(
          request(method, path, { 'x-internal-key': INTERNAL_KEY }),
          response(),
        );

        expect(entitlementService.getEntitlement).not.toHaveBeenCalled();
        expect(backendProxy.proxyRequest).toHaveBeenCalledTimes(1);
        expect(entitlementService.incrementMeetingsUsed).not.toHaveBeenCalled();
        expect(entitlementService.incrementAiActionsUsed).not.toHaveBeenCalled();
      },
    );

    it('skips the plan check when x-internal-key is right even if x-internal-service-key differs', async () => {
      await controller.handleRequest(
        request('POST', '/api/meetings', {
          'x-internal-key': INTERNAL_KEY,
          'x-internal-service-key': 'something-else',
        }),
        response(),
      );

      expect(entitlementService.getEntitlement).not.toHaveBeenCalled();
      expect(backendProxy.proxyRequest).toHaveBeenCalledTimes(1);
    });

    it('counts usage for a wrong key once the plan allows the request', async () => {
      entitlementService.getEntitlement.mockResolvedValue(entitlement({}));

      await controller.handleRequest(
        request('POST', '/api/meetings', { 'x-internal-key': 'x' }),
        response(),
      );

      expect(entitlementService.incrementMeetingsUsed).toHaveBeenCalledWith('org_1');
    });

    it.each(gatedRequests)(
      'treats every key as not internal on a %s path when INTERNAL_SERVICE_KEY is unset',
      async (_kind, method, path) => {
        internalServiceKey = undefined;

        await expect(
          controller.handleRequest(
            request(method, path, { 'x-internal-key': INTERNAL_KEY }),
            response(),
          ),
        ).rejects.toBeInstanceOf(ForbiddenException);
        expect(backendProxy.proxyRequest).not.toHaveBeenCalled();
      },
    );

    it('treats an empty header as not internal when INTERNAL_SERVICE_KEY is empty', async () => {
      internalServiceKey = '';

      await expect(
        controller.handleRequest(
          request('GET', '/api/linear/issues', { 'x-internal-key': '' }),
          response(),
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });
});
