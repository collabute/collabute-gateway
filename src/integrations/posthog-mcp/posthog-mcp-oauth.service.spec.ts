import { createHash } from 'crypto';
import type { ConfigService } from '@/core/config/config.service';
import type { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import type { DrizzleService } from '@/database/drizzle.service';
import {
  PosthogMcpOAuthService,
  PosthogReconnectRequiredError,
} from './posthog-mcp-oauth.service';

describe('PosthogMcpOAuthService OAuth callbacks', () => {
  const insertValues = jest.fn();
  const selectLimit = jest.fn();
  const updateWhere = jest.fn();

  const config = {
    get: jest.fn((key: string) => {
      switch (key) {
        case 'POSTHOG_OAUTH_ISSUER':
          return 'https://oauth.posthog.example';
        case 'POSTHOG_MCP_URL':
          return 'https://mcp.posthog.example';
        case 'POSTHOG_OAUTH_SCOPES':
          return '';
        case 'POSTHOG_MCP_HTTP_TIMEOUT_MS':
          return 5_000;
        case 'POSTHOG_MCP_RESULT_MAX_BYTES':
          return 100_000;
        case 'APP_URL':
          return 'https://api.example.com/';
        case 'FRONTEND_URL':
          return 'https://app.example.com/';
        default:
          return undefined;
      }
    }),
  } as unknown as ConfigService;

  const drizzle = {
    db: {
      insert: jest.fn(() => ({ values: insertValues })),
      select: jest.fn(() => ({
        from: jest.fn(() => ({
          where: jest.fn(() => ({ limit: selectLimit })),
        })),
      })),
      update: jest.fn(() => ({ set: jest.fn(() => ({ where: updateWhere })) })),
    },
  } as unknown as DrizzleService;

  const encryption = {
    encrypt: jest.fn((value: string) => `enc:${value}`),
    decrypt: jest.fn((value: string) => value.replace(/^enc:/, '')),
  } as unknown as TokenEncryptionService;

  let service: PosthogMcpOAuthService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new PosthogMcpOAuthService(config, drizzle, encryption);
  });

  it('binds mobile into the exact pending state hash', async () => {
    jest.spyOn(service as never, 'getOAuthMetadata').mockResolvedValue({
      authorization_endpoint: 'https://oauth.posthog.example/authorize',
      token_endpoint: 'https://oauth.posthog.example/token',
      registration_endpoint: 'https://oauth.posthog.example/register',
    } as never);
    jest
      .spyOn(service as never, 'registerClient')
      .mockResolvedValue({ client_id: 'client-1', client_secret: 'client-secret' } as never);

    const url = await service.getOAuthUrl('org-1', 'user-1', { returnTo: 'mobile' });
    const state = new URL(url).searchParams.get('state');

    expect(state).toMatch(/\.mobile$/);
    expect(insertValues).toHaveBeenCalledWith(
      expect.objectContaining({
        stateHash: createHash('sha256').update(state!).digest('hex'),
        organizationId: 'org-1',
        userId: 'user-1',
      }),
    );
  });

  it('binds desktop into the exact pending state hash', async () => {
    jest.spyOn(service as never, 'getOAuthMetadata').mockResolvedValue({
      authorization_endpoint: 'https://oauth.posthog.example/authorize',
      token_endpoint: 'https://oauth.posthog.example/token',
      registration_endpoint: 'https://oauth.posthog.example/register',
    } as never);
    jest
      .spyOn(service as never, 'registerClient')
      .mockResolvedValue({ client_id: 'client-1', client_secret: 'client-secret' } as never);

    const url = await service.getOAuthUrl('org-1', 'user-1', { returnTo: 'desktop' });
    const state = new URL(url).searchParams.get('state');

    expect(state).toMatch(/\.desktop$/);
    expect(insertValues).toHaveBeenCalledWith(
      expect.objectContaining({
        stateHash: createHash('sha256').update(state!).digest('hex'),
        organizationId: 'org-1',
        userId: 'user-1',
      }),
    );
  });

  it('returns desktop callbacks directly to the Collabute app', async () => {
    selectLimit.mockResolvedValueOnce([{ id: 'state-1' }]);

    const redirect = await service.handleCallback({
      state: 'opaque.desktop',
      error: 'access_denied',
    });

    expect(redirect).toBe('collabute://open?integration=posthog&status=error&error=access_denied');
    expect(updateWhere).toHaveBeenCalled();
  });

  it('returns provider errors to mobile only after state validation', async () => {
    selectLimit.mockResolvedValueOnce([{ id: 'state-1' }]);

    const redirect = await service.handleCallback({
      state: 'opaque.mobile',
      error: 'access_denied',
    });

    expect(redirect).toBe(
      'collabute-mobile://integrations/oauth-complete?provider=posthog&status=error&error=access_denied',
    );
    expect(updateWhere).toHaveBeenCalled();
  });

  it('does not trust a mobile marker that failed state lookup', async () => {
    selectLimit.mockResolvedValueOnce([]);

    const redirect = await service.handleCallback({
      state: 'attacker.mobile',
      error: 'access_denied',
    });

    expect(redirect).toBe(
      'https://app.example.com/app/integrations?provider=posthog&status=error&error=expired_or_invalid_state',
    );
  });

  it('reduces unknown provider errors before returning to mobile', async () => {
    selectLimit.mockResolvedValueOnce([{ id: 'state-1' }]);

    const redirect = await service.handleCallback({
      state: 'opaque.mobile',
      error: 'token=secret',
    });

    expect(redirect).toBe(
      'collabute-mobile://integrations/oauth-complete?provider=posthog&status=error&error=oauth_failed',
    );
  });

  it('returns successful web callbacks to the frontend integrations dashboard', async () => {
    selectLimit.mockResolvedValueOnce([
      {
        id: 'state-1',
        organizationId: 'org-1',
        userId: 'user-1',
        clientId: 'client-1',
        clientSecretEncrypted: null,
        codeVerifierEncrypted: 'enc:verifier',
        redirectUri: 'https://api.example.com/api/posthog/oauth/callback',
        scopes: ['openid'],
      },
    ]);
    jest.spyOn(service as never, 'getOAuthMetadata').mockResolvedValue({} as never);
    jest
      .spyOn(service as never, 'exchangeCode')
      .mockResolvedValue({ access_token: 'access-token' } as never);
    jest.spyOn(service as never, 'fetchConnectedUser').mockResolvedValue(null as never);
    jest.spyOn(service as never, 'discoverProjects').mockResolvedValue([] as never);
    jest.spyOn(service as never, 'upsertConfig').mockResolvedValue(undefined as never);

    const redirect = await service.handleCallback({ state: 'opaque', code: 'code-1' });

    expect(redirect).toBe(
      'https://app.example.com/app/integrations?provider=posthog&status=success',
    );
    expect(updateWhere).toHaveBeenCalled();
  });

  it('returns safe web callback errors to the frontend integrations dashboard', async () => {
    selectLimit.mockResolvedValueOnce([{ id: 'state-1' }]);

    const redirect = await service.handleCallback({
      state: 'opaque',
      error: 'token=secret',
    });

    expect(redirect).toBe(
      'https://app.example.com/app/integrations?provider=posthog&status=error&error=oauth_failed',
    );
    expect(updateWhere).toHaveBeenCalled();
  });

  it('never sends production OAuth completions to a loopback frontend', () => {
    const productionConfig = {
      get: jest.fn((key: string) => {
        switch (key) {
          case 'NODE_ENV':
            return 'production';
          case 'FRONTEND_URL':
            return 'http://localhost:3000';
          case 'LANDING_URL':
            return 'https://collabute.ai/';
          case 'POSTHOG_OAUTH_ISSUER':
            return 'https://oauth.posthog.example';
          case 'POSTHOG_MCP_URL':
            return 'https://mcp.posthog.example';
          case 'POSTHOG_OAUTH_SCOPES':
            return '';
          case 'POSTHOG_MCP_HTTP_TIMEOUT_MS':
            return 5_000;
          case 'POSTHOG_MCP_RESULT_MAX_BYTES':
            return 100_000;
          case 'APP_URL':
            return 'https://api.collabute.ai';
          default:
            return undefined;
        }
      }),
    } as unknown as ConfigService;
    const productionService = new PosthogMcpOAuthService(productionConfig, drizzle, encryption);

    const redirect = (
      productionService as unknown as {
        completeRedirect(status: 'success' | 'error'): string;
      }
    ).completeRedirect('success');

    expect(redirect).toBe('https://collabute.ai/app/integrations?provider=posthog&status=success');
  });

  it('persists the selected PostHog project before returning status', async () => {
    const configRow = {
      posthogAccessToken: 'enc:token',
      posthogAvailableProjects: [
        {
          id: 'project-2',
          name: 'Production',
          organizationId: 'posthog-org-1',
          organizationName: 'Acme',
        },
      ],
    };
    jest.spyOn(service as never, 'getConfigOrThrow').mockResolvedValue(configRow as never);
    const upsert = jest
      .spyOn(service as never, 'upsertConfig')
      .mockResolvedValue(undefined as never);
    jest.spyOn(service, 'getStatus').mockResolvedValue({ connected: true } as never);

    await service.selectProject('org-1', 'project-2');

    expect(upsert).toHaveBeenCalledWith(
      'org-1',
      expect.objectContaining({
        posthogProjectId: 'project-2',
        posthogProjectName: 'Production',
        posthogOrganizationId: 'posthog-org-1',
        posthogOrganizationName: 'Acme',
        posthogLastValidationError: null,
      }),
    );
  });

  it('uses the configured default project when a tool omits projectId', async () => {
    jest.spyOn(service as never, 'getConfigOrThrow').mockResolvedValue({
      posthogAccessToken: 'enc:token',
      posthogProjectId: 'project-2',
      posthogProjectName: 'Production',
      posthogOrganizationId: 'posthog-org-1',
      posthogOrganizationName: 'Acme',
      posthogAvailableProjects: [
        {
          id: 'project-2',
          name: 'Production',
          organizationId: 'posthog-org-1',
          organizationName: 'Acme',
        },
      ],
    } as never);
    jest.spyOn(service, 'getAccessToken').mockResolvedValue('access-token');
    const callMcpTool = jest
      .spyOn(service as never, 'callMcpTool')
      .mockResolvedValue({ results: [] } as never);

    await service.callAllowedTool('org-1', 'query-run', { query: 'select 1' });

    expect(callMcpTool).toHaveBeenCalledWith(
      'query-run',
      { query: 'select 1' },
      expect.objectContaining({
        projectId: 'project-2',
        organizationId: 'posthog-org-1',
      }),
    );
  });

  it('auto-selects the only available project for project-scoped tools', async () => {
    const configRow = {
      posthogAccessToken: 'enc:token',
      posthogAvailableProjects: [
        {
          id: 'project-1',
          name: 'Collabute',
          organizationId: 'posthog-org-1',
          organizationName: 'Collabute',
        },
      ],
    };
    jest.spyOn(service as never, 'getConfigOrThrow').mockResolvedValue(configRow as never);
    jest.spyOn(service, 'getAccessToken').mockResolvedValue('access-token');
    const upsert = jest
      .spyOn(service as never, 'upsertConfig')
      .mockResolvedValue(undefined as never);
    jest.spyOn(service as never, 'callMcpTool').mockResolvedValue({ results: [] } as never);

    await service.callAllowedTool('org-1', 'query-run', { query: 'select 1' });

    expect(upsert).toHaveBeenCalledWith(
      'org-1',
      expect.objectContaining({
        posthogProjectId: 'project-1',
        posthogProjectName: 'Collabute',
        posthogOrganizationId: 'posthog-org-1',
        posthogOrganizationName: 'Collabute',
      }),
    );
  });

  it('marks the integration for reconnect when the refresh token is rejected', async () => {
    jest.spyOn(service as never, 'getConfigOrThrow').mockResolvedValue({
      posthogAccessToken: 'enc:stale-access-token',
      posthogRefreshToken: 'enc:refresh-token',
      posthogExpiresAt: new Date(Date.now() - 60_000).toISOString(),
      posthogMcpResource: 'https://mcp.posthog.example',
      posthogOAuthClientId: 'client-1',
    } as never);
    jest
      .spyOn(service as never, 'getOAuthMetadata')
      .mockResolvedValue({ token_endpoint: 'https://oauth.posthog.example/token' } as never);
    const upsert = jest
      .spyOn(service as never, 'upsertConfig')
      .mockResolvedValue(undefined as never);
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: false,
      status: 400,
      text: async () =>
        '{"error":"invalid_request","error_description":"Unable to determine region"}',
    } as never);

    await expect(service.getAccessToken('org-1')).rejects.toBeInstanceOf(
      PosthogReconnectRequiredError,
    );
    expect(upsert).toHaveBeenCalledWith(
      'org-1',
      expect.objectContaining({ posthogLastValidationError: 'Reconnect PostHog to restore access' }),
    );

    fetchMock.mockRestore();
  });

  it('grants all organization roles access on new PostHog connections', async () => {
    jest.spyOn(service as never, 'getSettingsRow').mockResolvedValue(undefined as never);

    await (
      service as unknown as {
        upsertConfig: (
          organizationId: string,
          config: { posthogAccessToken: string },
          installedBy: string,
        ) => Promise<void>;
      }
    ).upsertConfig('org-1', { posthogAccessToken: 'enc:token' }, 'user-1');

    expect(insertValues).toHaveBeenCalledWith(
      expect.objectContaining({
        allowedRoles: ['member', 'pm', 'admin', 'owner'],
      }),
    );
  });
});
