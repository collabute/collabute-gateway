import { Test, TestingModule } from '@nestjs/testing';
import { createHash } from 'crypto';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import { IntegrationNotificationService } from '@/integrations/shared/integration-notification.service';
import { NotionOauthService } from './notion-oauth.service';

describe('NotionOauthService', () => {
  let service: NotionOauthService;

  const insertValuesMock = jest.fn();
  const updateWhereMock = jest.fn();
  const selectLimitMock = jest.fn();

  const drizzleServiceMock = {
    db: {
      insert: jest.fn(() => ({
        values: insertValuesMock.mockReturnValue({
          onConflictDoUpdate: jest.fn(),
        }),
      })),
      update: jest.fn(() => ({ set: jest.fn(() => ({ where: updateWhereMock })) })),
      select: jest.fn(() => ({
        from: jest.fn(() => ({
          where: jest.fn(() => ({ limit: selectLimitMock })),
        })),
      })),
      delete: jest.fn(() => ({ where: jest.fn() })),
    },
  };

  const configServiceMock = {
    get: jest.fn((key: string): string | undefined => {
      switch (key) {
        case 'NOTION_CLIENT_ID':
          return 'client-id';
        case 'NOTION_CLIENT_SECRET':
          return 'client-secret';
        case 'APP_URL':
          return 'https://api.example.com/';
        default:
          return undefined;
      }
    }),
  };

  const tokenEncryptionMock = {
    encrypt: jest.fn((value: string) => `enc:${value}`),
    decrypt: jest.fn((value: string) => value.replace(/^enc:/, '')),
  };

  const integrationNotificationsMock = {
    notifyConnected: jest.fn(),
    notifyDisconnected: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        NotionOauthService,
        { provide: DrizzleService, useValue: drizzleServiceMock },
        { provide: ConfigService, useValue: configServiceMock },
        { provide: TokenEncryptionService, useValue: tokenEncryptionMock },
        { provide: IntegrationNotificationService, useValue: integrationNotificationsMock },
      ],
    }).compile();

    service = module.get<NotionOauthService>(NotionOauthService);
  });

  describe('createAuthorizationUrl', () => {
    it('stores a hashed state and returns the Notion authorize URL', async () => {
      const { url, state } = await service.createAuthorizationUrl('user-1', 'org-1');

      const parsed = new URL(url);
      expect(parsed.origin + parsed.pathname).toBe('https://api.notion.com/v1/oauth/authorize');
      expect(parsed.searchParams.get('client_id')).toBe('client-id');
      expect(parsed.searchParams.get('owner')).toBe('user');
      expect(parsed.searchParams.get('response_type')).toBe('code');
      expect(parsed.searchParams.get('state')).toBe(state);
      expect(parsed.searchParams.get('redirect_uri')).toBe(
        'https://api.example.com/api/notion/oauth/callback',
      );

      const inserted = insertValuesMock.mock.calls[0][0];
      const expectedHash = createHash('sha256').update(state).digest('hex');
      expect(inserted.stateHash).toBe(expectedHash);
      expect(inserted.stateHash).not.toBe(state);
      expect(inserted.userId).toBe('user-1');
      expect(inserted.organizationId).toBe('org-1');
      expect(inserted.expiresAt.getTime()).toBeGreaterThan(Date.now());
    });

    it('binds the mobile return target into the hashed state', async () => {
      const { url, state } = await service.createAuthorizationUrl('user-1', 'org-1', {
        returnTo: 'mobile',
      });

      expect(state).toMatch(/\.mobile$/);
      expect(new URL(url).searchParams.get('state')).toBe(state);
      expect(insertValuesMock.mock.calls[0][0].stateHash).toBe(
        createHash('sha256').update(state).digest('hex'),
      );
    });

    it('binds the web return target into the hashed state', async () => {
      const { url, state } = await service.createAuthorizationUrl('user-1', 'org-1', {
        returnTo: 'web',
      });

      expect(state).toMatch(/\.web$/);
      expect(new URL(url).searchParams.get('state')).toBe(state);
      expect(insertValuesMock.mock.calls[0][0].stateHash).toBe(
        createHash('sha256').update(state).digest('hex'),
      );
    });
  });

  describe('getWebCallbackUrl', () => {
    it('returns to the fixed frontend integrations route with a safe status', () => {
      configServiceMock.get.mockImplementation((key: string) => {
        if (key === 'FRONTEND_URL') return 'https://dev.collabute.ai/';
        if (key === 'NOTION_CLIENT_ID') return 'client-id';
        if (key === 'NOTION_CLIENT_SECRET') return 'client-secret';
        if (key === 'APP_URL') return 'https://api.example.com/';
        return undefined;
      });

      expect(service.getWebCallbackUrl('success')).toBe(
        'https://dev.collabute.ai/app/integrations?provider=notion&status=success',
      );
      expect(service.getWebCallbackUrl('error', 'untrusted provider description')).toBe(
        'https://dev.collabute.ai/app/integrations?provider=notion&status=error&error=oauth_failed',
      );
    });
  });

  describe('handleCallback', () => {
    it('rejects a missing state', async () => {
      const result = await service.handleCallback({ code: 'abc' });
      expect(result).toEqual({ status: 'error', error: 'missing_params' });
    });

    it('rejects an unknown or expired state', async () => {
      selectLimitMock.mockResolvedValueOnce([]);
      const result = await service.handleCallback({ code: 'abc', state: 'bogus' });
      expect(result).toEqual({ status: 'error', error: 'expired_or_invalid_state' });
    });

    it('consumes the state and stores the encrypted token on success', async () => {
      selectLimitMock.mockResolvedValueOnce([
        {
          id: 'state-row',
          userId: 'user-1',
          redirectUri: 'https://api.example.com/api/notion/oauth/callback',
        },
      ]);
      // saveConnection's existence check (no prior Notion connection for this user).
      selectLimitMock.mockResolvedValueOnce([]);

      const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          access_token: 'secret-token',
          bot_id: 'bot-1',
          workspace_id: 'ws-1',
          workspace_name: 'Acme',
          workspace_icon: null,
        }),
      } as unknown as Response);

      try {
        const result = await service.handleCallback({ code: 'the-code', state: 'the-state' });

        expect(result).toEqual({ status: 'success' });
        expect(drizzleServiceMock.db.update).toHaveBeenCalled();

        const [tokenUrl, requestInit] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(tokenUrl).toBe('https://api.notion.com/v1/oauth/token');
        const headers = requestInit.headers as Record<string, string>;
        expect(headers.Authorization).toBe(
          `Basic ${Buffer.from('client-id:client-secret').toString('base64')}`,
        );
        expect(JSON.parse(requestInit.body as string)).toEqual({
          grant_type: 'authorization_code',
          code: 'the-code',
          redirect_uri: 'https://api.example.com/api/notion/oauth/callback',
        });

        expect(tokenEncryptionMock.encrypt).toHaveBeenCalledWith('secret-token');
        const inserted = insertValuesMock.mock.calls[0][0];
        expect(inserted.accessToken).toBe('enc:secret-token');
        expect(inserted.userId).toBe('user-1');
      } finally {
        fetchMock.mockRestore();
      }
    });

    it('marks the state consumed and surfaces provider errors', async () => {
      selectLimitMock.mockResolvedValueOnce([
        { id: 'state-row', userId: 'user-1', redirectUri: 'https://x/cb' },
      ]);

      const result = await service.handleCallback({ state: 'the-state', error: 'access_denied' });

      expect(result).toEqual({ status: 'error', error: 'access_denied' });
      expect(drizzleServiceMock.db.update).toHaveBeenCalled();
    });

    it('returns mobile only after the complete state matched a pending row', async () => {
      selectLimitMock.mockResolvedValueOnce([
        { id: 'state-row', userId: 'user-1', redirectUri: 'https://x/cb' },
      ]);

      const result = await service.handleCallback({
        state: 'opaque-secret.mobile',
        error: 'access_denied',
      });

      expect(result).toEqual({
        status: 'error',
        error: 'access_denied',
        returnTo: 'mobile',
      });
    });

    it('returns web only after the complete state matched a pending row', async () => {
      selectLimitMock.mockResolvedValueOnce([
        { id: 'state-row', userId: 'user-1', redirectUri: 'https://x/cb' },
      ]);

      const result = await service.handleCallback({
        state: 'opaque-secret.web',
        error: 'access_denied',
      });

      expect(result).toEqual({
        status: 'error',
        error: 'access_denied',
        returnTo: 'web',
      });
    });

    it('does not trust a mobile marker on an unknown state', async () => {
      selectLimitMock.mockResolvedValueOnce([]);

      const result = await service.handleCallback({
        state: 'attacker-controlled.mobile',
        error: 'access_denied',
      });

      expect(result).toEqual({ status: 'error', error: 'expired_or_invalid_state' });
    });
  });

  describe('getConfigurationError', () => {
    it('returns null when configured', () => {
      expect(service.getConfigurationError()).toBeNull();
    });
  });

  describe('integration notifications', () => {
    it('fires a connected notification only when there was no prior connection', async () => {
      const drizzleMock = {
        db: {
          select: jest.fn(() => ({
            from: jest.fn(() => ({
              where: jest.fn(() => ({ limit: jest.fn().mockResolvedValue([]) })),
            })),
          })),
          insert: jest.fn(() => ({
            values: jest.fn(() => ({ onConflictDoUpdate: jest.fn().mockResolvedValue(undefined) })),
          })),
        },
      };
      const tokenEncryptionMock = {
        encrypt: jest.fn((v: string) => `enc:${v}`),
        decrypt: jest.fn(),
      };
      const notificationsMock = { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() };
      const service = new NotionOauthService(
        drizzleMock as never,
        configServiceMock as never,
        tokenEncryptionMock as never,
        notificationsMock as never,
      );

      await (
        service as unknown as { saveConnection: (userId: string, tokens: unknown) => Promise<void> }
      ).saveConnection('user_1', { access_token: 'token', bot_id: 'bot_1' });

      expect(notificationsMock.notifyConnected).toHaveBeenCalledWith('user_1', 'notion');
    });

    it('does not fire a connected notification when a connection already existed', async () => {
      const drizzleMock = {
        db: {
          select: jest.fn(() => ({
            from: jest.fn(() => ({
              where: jest.fn(() => ({
                limit: jest.fn().mockResolvedValue([{ userId: 'user_1' }]),
              })),
            })),
          })),
          insert: jest.fn(() => ({
            values: jest.fn(() => ({ onConflictDoUpdate: jest.fn().mockResolvedValue(undefined) })),
          })),
        },
      };
      const tokenEncryptionMock = {
        encrypt: jest.fn((v: string) => `enc:${v}`),
        decrypt: jest.fn(),
      };
      const notificationsMock = { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() };
      const service = new NotionOauthService(
        drizzleMock as never,
        configServiceMock as never,
        tokenEncryptionMock as never,
        notificationsMock as never,
      );

      await (
        service as unknown as { saveConnection: (userId: string, tokens: unknown) => Promise<void> }
      ).saveConnection('user_1', { access_token: 'token', bot_id: 'bot_1' });

      expect(notificationsMock.notifyConnected).not.toHaveBeenCalled();
    });

    it('fires a disconnected notification on disconnect', async () => {
      const drizzleMock = {
        db: { delete: jest.fn(() => ({ where: jest.fn().mockResolvedValue(undefined) })) },
      };
      const tokenEncryptionMock = { encrypt: jest.fn(), decrypt: jest.fn() };
      const notificationsMock = { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() };
      const service = new NotionOauthService(
        drizzleMock as never,
        configServiceMock as never,
        tokenEncryptionMock as never,
        notificationsMock as never,
      );

      await service.disconnect('user_1');

      expect(notificationsMock.notifyDisconnected).toHaveBeenCalledWith('user_1', 'notion');
    });
  });
});
