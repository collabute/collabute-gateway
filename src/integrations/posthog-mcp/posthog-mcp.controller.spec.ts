import type { Response } from 'express';
import type { RequestUser } from '@/identity/session/types';
import type { PermissionsService } from '@/identity/permissions/permissions.service';
import { PosthogMcpController } from './posthog-mcp.controller';
import type { PosthogMcpOAuthService } from './posthog-mcp-oauth.service';

describe('PosthogMcpController OAuth return targets', () => {
  const permissions = {
    canManageIntegration: jest.fn(async () => true),
  } as unknown as PermissionsService;
  const user = {
    id: 'user-1',
    activeOrganizationId: 'org-1',
    membership: { role: 'owner' },
  } as RequestUser;

  it('passes only the fixed mobile return target to state creation', async () => {
    const posthog = {
      getOAuthUrl: jest.fn(async () => 'https://posthog.example/authorize'),
    } as unknown as PosthogMcpOAuthService;
    const controller = new PosthogMcpController(permissions, posthog);

    await controller.oauthUrl(user, 'mobile');

    expect(posthog.getOAuthUrl).toHaveBeenCalledWith('org-1', 'user-1', {
      returnTo: 'mobile',
    });
  });

  it('defaults callers without a return target to the desktop app', async () => {
    const posthog = {
      getOAuthUrl: jest.fn(async () => 'https://posthog.example/authorize'),
    } as unknown as PosthogMcpOAuthService;
    const controller = new PosthogMcpController(permissions, posthog);

    await controller.oauthUrl(user);

    expect(posthog.getOAuthUrl).toHaveBeenCalledWith('org-1', 'user-1', {
      returnTo: 'desktop',
    });
  });

  it('preserves the explicit web return target', async () => {
    const posthog = {
      getOAuthUrl: jest.fn(async () => 'https://posthog.example/authorize'),
    } as unknown as PosthogMcpOAuthService;
    const controller = new PosthogMcpController(permissions, posthog);

    await controller.oauthUrl(user, 'web');

    expect(posthog.getOAuthUrl).toHaveBeenCalledWith('org-1', 'user-1', {
      returnTo: 'web',
    });
  });

  it('redirects with the service result for success and error callbacks', async () => {
    const posthog = {
      handleCallback: jest.fn(
        async () =>
          'collabute-mobile://integrations/oauth-complete?provider=posthog&status=success',
      ),
    } as unknown as PosthogMcpOAuthService;
    const controller = new PosthogMcpController(permissions, posthog);
    const response = { redirect: jest.fn() } as unknown as Response;

    await controller.callback('code', 'opaque.mobile', undefined, response);

    expect(posthog.handleCallback).toHaveBeenCalledWith({
      code: 'code',
      state: 'opaque.mobile',
      error: undefined,
    });
    expect(response.redirect).toHaveBeenCalledWith(
      'collabute-mobile://integrations/oauth-complete?provider=posthog&status=success',
    );
  });
});
