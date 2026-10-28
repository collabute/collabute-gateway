import { HttpException, NotFoundException } from '@nestjs/common';
import type { Response } from 'express';
import { userMcpConnections, userMcpOAuthStates } from '@/database/schema';
import type { RequestUser } from '@/identity/session/types';
import { createConnectorFixture } from '../../../test/mocks/mcp-connectors-fixture';
import { McpConnectorsController } from './mcp-connectors.controller';

describe('McpConnectorsController', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  const user = { id: 'user-1', activeOrganizationId: 'org-1' } as RequestUser;

  function setup(options: Parameters<typeof createConnectorFixture>[0] = {}) {
    const fixture = createConnectorFixture(options);
    global.fetch = fixture.fetchMock as unknown as typeof fetch;
    const service = fixture.createService();
    return { ...fixture, service, controller: new McpConnectorsController(service) };
  }

  const response = () => ({ redirect: jest.fn() }) as unknown as Response & { redirect: jest.Mock };

  it('GET /api/mcp-connectors lists providers with the caller status', async () => {
    const { controller, seedLinearConnection } = setup();
    seedLinearConnection('user-1');

    const { connectors } = await controller.list(user);

    expect(connectors.map((c) => [c.provider, c.status])).toEqual([
      ['linear', 'connected'],
      ['acme', 'disconnected'],
    ]);
  });

  describe('GET :provider/oauth/url', () => {
    it('returns an authorize URL bound to the caller, defaulting to the desktop app', async () => {
      const { controller, drizzle } = setup();

      const { url } = await controller.oauthUrl(user, 'linear');

      const state = new URL(url).searchParams.get('state')!;
      expect(state).toMatch(/\.desktop$/);
      expect(drizzle.rows(userMcpOAuthStates)[0]).toMatchObject({
        userId: 'user-1',
        provider: 'linear',
      });
    });

    it('passes explicit mobile/web return targets', async () => {
      const { controller, service } = setup();
      const spy = jest.spyOn(service, 'getOAuthUrl').mockResolvedValue('https://x');

      await controller.oauthUrl(user, 'linear', 'mobile');
      await controller.oauthUrl(user, 'linear', 'https://evil.example');

      expect(spy.mock.calls.map((call) => call[2])).toEqual([
        { returnTo: 'mobile' },
        { returnTo: 'desktop' },
      ]);
    });

    it('404s for unknown providers and 503s for unconfigured pre-registered clients', async () => {
      const { controller } = setup({ acmeConfigured: false });

      await expect(controller.oauthUrl(user, 'jira')).rejects.toBeInstanceOf(NotFoundException);
      const error = await controller.oauthUrl(user, 'acme').catch((e: unknown) => e);
      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(503);
    });

    it('hides upstream discovery failures behind a 500', async () => {
      const { controller } = setup();
      global.fetch = jest.fn(async () => new Response('down', { status: 503 })) as never;

      const error = await controller.oauthUrl(user, 'linear').catch((e: unknown) => e);
      expect((error as HttpException).getStatus()).toBe(500);
    });
  });

  describe('GET :provider/oauth/callback', () => {
    it('connects and redirects to the bound return target', async () => {
      const { controller, drizzle } = setup();
      const { url } = await controller.oauthUrl(user, 'linear', 'web');
      const res = response();

      await controller.callback(
        'linear',
        'code',
        new URL(url).searchParams.get('state')!,
        undefined,
        res,
      );

      expect(res.redirect).toHaveBeenCalledWith(
        'https://app.example.com/app/integrations?provider=mcp_linear&status=success',
      );
      expect(drizzle.rows(userMcpConnections)).toHaveLength(1);
    });

    it('redirects with expired_or_invalid_state for a bad state', async () => {
      const { controller, drizzle } = setup();
      const res = response();

      await controller.callback('linear', 'code', 'forged-state', undefined, res);

      expect(res.redirect).toHaveBeenCalledWith(
        'https://app.example.com/app/integrations?provider=mcp_linear&status=error&error=expired_or_invalid_state',
      );
      expect(drizzle.rows(userMcpConnections)).toHaveLength(0);
    });

    it('redirects with expired_or_invalid_state for an expired state', async () => {
      const { controller, drizzle, tokenRequests } = setup();
      const { url } = await controller.oauthUrl(user, 'linear', 'desktop');
      drizzle.rows(userMcpOAuthStates)[0].expiresAt = new Date(Date.now() - 1);
      const res = response();

      await controller.callback(
        'linear',
        'code',
        new URL(url).searchParams.get('state')!,
        undefined,
        res,
      );

      expect(res.redirect).toHaveBeenCalledWith(
        'https://app.example.com/app/integrations?provider=mcp_linear&status=error&error=expired_or_invalid_state',
      );
      expect(tokenRequests).toHaveLength(0);
    });

    it('redirects with missing_params when no state is sent', async () => {
      const { controller } = setup();
      const res = response();

      await controller.callback('linear', undefined, undefined, undefined, res);

      expect(res.redirect).toHaveBeenCalledWith(
        'https://app.example.com/app/integrations?provider=mcp_linear&status=error&error=missing_params',
      );
    });

    it('404s for unknown providers', async () => {
      const { controller } = setup();
      await expect(
        controller.callback('jira', 'code', 'state', undefined, response()),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('POST :provider/disconnect', () => {
    it('removes only the caller connection', async () => {
      const { controller, drizzle, seedLinearConnection } = setup();
      seedLinearConnection('user-1');
      seedLinearConnection('user-2');

      await expect(controller.disconnect(user, 'linear')).resolves.toEqual({ success: true });

      expect(drizzle.rows(userMcpConnections).map((row) => row.userId)).toEqual(['user-2']);
    });

    it('is a no-op when not connected and 404s for unknown providers', async () => {
      const { controller } = setup();
      await expect(controller.disconnect(user, 'linear')).resolves.toEqual({ success: true });
      await expect(controller.disconnect(user, 'jira')).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});
