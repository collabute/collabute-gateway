import type { Response } from 'express';
import type { RequestUser } from '@/identity/session/types';
import { NotionController } from './notion.controller';
import type { NotionOauthService } from './notion-oauth.service';

describe('NotionController mobile OAuth', () => {
  const user = {
    id: 'user-1',
    activeOrganizationId: 'org-1',
    membership: { organizationId: 'org-1' },
  } as RequestUser;

  it('requests only the fixed mobile return target', async () => {
    const notionOauth = {
      getConfigurationError: jest.fn(() => null),
      createAuthorizationUrl: jest.fn(async () => ({ url: 'https://notion.example', state: 's' })),
    } as unknown as NotionOauthService;
    const controller = new NotionController(notionOauth);

    await controller.getOauthUrl(user, 'mobile');

    expect(notionOauth.createAuthorizationUrl).toHaveBeenCalledWith('user-1', 'org-1', {
      returnTo: 'mobile',
    });
  });

  it('requests only the fixed web return target', async () => {
    const notionOauth = {
      getConfigurationError: jest.fn(() => null),
      createAuthorizationUrl: jest.fn(async () => ({ url: 'https://notion.example', state: 's' })),
    } as unknown as NotionOauthService;
    const controller = new NotionController(notionOauth);

    await controller.getOauthUrl(user, 'web');

    expect(notionOauth.createAuthorizationUrl).toHaveBeenCalledWith('user-1', 'org-1', {
      returnTo: 'web',
    });
  });

  it('returns a validated web callback to the integrations page', async () => {
    const notionOauth = {
      handleCallback: jest.fn(async () => ({
        status: 'success' as const,
        returnTo: 'web' as const,
      })),
      getWebCallbackUrl: jest.fn(() =>
        'https://dev.collabute.ai/app/integrations?provider=notion&status=success',
      ),
    } as unknown as NotionOauthService;
    const controller = new NotionController(notionOauth);
    const response = { redirect: jest.fn() } as unknown as Response;

    await controller.handleOauthCallback('code', 'opaque.web', undefined, response);

    expect(response.redirect).toHaveBeenCalledWith(
      'https://dev.collabute.ai/app/integrations?provider=notion&status=success',
    );
  });

  it('redirects a validated mobile callback to the fixed native URI', async () => {
    const notionOauth = {
      handleCallback: jest.fn(async () => ({
        status: 'error' as const,
        error: 'access_denied',
        returnTo: 'mobile' as const,
      })),
    } as unknown as NotionOauthService;
    const controller = new NotionController(notionOauth);
    const response = { redirect: jest.fn() } as unknown as Response;

    await controller.handleOauthCallback(undefined, 'opaque.mobile', 'access_denied', response);

    expect(response.redirect).toHaveBeenCalledWith(
      'collabute-mobile://integrations/oauth-complete?provider=notion&status=error&error=access_denied',
    );
  });

  it('does not place arbitrary provider errors in the native URI', async () => {
    const notionOauth = {
      handleCallback: jest.fn(async () => ({
        status: 'error' as const,
        error: 'secret description',
        returnTo: 'mobile' as const,
      })),
    } as unknown as NotionOauthService;
    const controller = new NotionController(notionOauth);
    const response = { redirect: jest.fn() } as unknown as Response;

    await controller.handleOauthCallback(undefined, 'opaque.mobile', 'provider-error', response);

    expect(response.redirect).toHaveBeenCalledWith(
      'collabute-mobile://integrations/oauth-complete?provider=notion&status=error&error=oauth_failed',
    );
  });
});
