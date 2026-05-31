import { GoogleOAuthService } from './google-oauth.service';

describe('GoogleOAuthService', () => {
  const drizzleMock = { db: {} };
  const configMock = {
    get: jest.fn((key: string) => {
      if (key === 'GOOGLE_CLIENT_ID') return 'client-id';
      if (key === 'GOOGLE_CLIENT_SECRET') return 'client-secret';
      if (key === 'INTERNAL_SERVICE_KEY') return 'internal-secret';
      if (key === 'APP_URL') return 'https://api.collabute.com';
      return undefined;
    }),
  };

  it('generates auth URL with calendar, email, and read-only contacts scopes', () => {
    const service = new GoogleOAuthService(drizzleMock as never, configMock as never);

    const { url } = service.getAuthUrl('user_123', 'http://127.0.0.1:3000/callback');
    const params = new URL(url).searchParams;

    const scope = params.get('scope');
    expect(scope).toBe(
      [
        'https://www.googleapis.com/auth/calendar.events.readonly',
        'https://www.googleapis.com/auth/userinfo.email',
        'https://www.googleapis.com/auth/contacts.readonly',
        'https://www.googleapis.com/auth/contacts.other.readonly',
      ].join(' '),
    );
    expect(scope).not.toContain('gmail');
    expect(scope).not.toContain('profile');
  });

  it('generates mobile auth URL with hosted callback and signed state', async () => {
    const drizzleMock = { db: {} };
    const service = new GoogleOAuthService(drizzleMock as never, configMock as never);
    const { url, state } = service.getMobileAuthUrl('user_123');
    const params = new URL(url).searchParams;

    expect(params.get('redirect_uri')).toBe('https://api.collabute.com/api/google-oauth/oauth/callback');
    expect(params.get('state')).toBe(state);

    jest.spyOn(service, 'exchangeCode').mockResolvedValue({
      access_token: 'access-token',
      refresh_token: 'refresh-token',
      expires_in: 3600,
      token_type: 'Bearer',
      scope: 'scope',
    });
    jest.spyOn(service, 'getUserInfo').mockResolvedValue({
      email: 'calendar@example.com',
      verified_email: true,
    });
    jest.spyOn(service, 'saveTokens').mockResolvedValue(undefined);

    await expect(service.handleMobileCallback('auth-code', state)).resolves.toEqual({
      email: 'calendar@example.com',
    });
    expect(service.exchangeCode).toHaveBeenCalledWith(
      'auth-code',
      'https://api.collabute.com/api/google-oauth/oauth/callback',
    );
    expect(service.saveTokens).toHaveBeenCalledWith(
      'user_123',
      expect.objectContaining({ access_token: 'access-token' }),
      'calendar@example.com',
    );
  });

  it('recovers missing email from Google and persists it during status check', async () => {
    const limitMock = jest.fn().mockResolvedValue([
      {
        email: null,
        expiresAt: new Date(Date.now() + 3600000),
        scopes: [
          'https://www.googleapis.com/auth/calendar.events.readonly',
          'https://www.googleapis.com/auth/userinfo.email',
          'https://www.googleapis.com/auth/contacts.readonly',
          'https://www.googleapis.com/auth/contacts.other.readonly',
        ].join(' '),
      },
    ]);
    const whereMock = jest.fn().mockReturnValue({ limit: limitMock });
    const fromMock = jest.fn().mockReturnValue({ where: whereMock });
    const selectMock = jest.fn().mockReturnValue({ from: fromMock });
    const updateWhereMock = jest.fn().mockResolvedValue(undefined);
    const updateSetMock = jest.fn().mockReturnValue({ where: updateWhereMock });
    const updateMock = jest.fn().mockReturnValue({ set: updateSetMock });
    const drizzleMock = {
      db: {
        select: selectMock,
        update: updateMock,
      },
    };
    const service = new GoogleOAuthService(drizzleMock as never, configMock as never);

    jest.spyOn(service, 'getAccessToken').mockResolvedValue('access-token');
    jest.spyOn(service, 'getUserInfo').mockResolvedValue({
      email: 'calendar@example.com',
      verified_email: true,
    });

    await expect(service.isConnected('user_123')).resolves.toEqual({
      connected: true,
      email: 'calendar@example.com',
      needsReauth: false,
    });

    expect(updateMock).toHaveBeenCalled();
    expect(updateSetMock).toHaveBeenCalledWith({ email: 'calendar@example.com' });
  });

  it('flags needsReauth when stored scopes are missing contacts.other.readonly', async () => {
    const limitMock = jest.fn().mockResolvedValue([
      {
        email: 'calendar@example.com',
        expiresAt: new Date(Date.now() + 3600000),
        scopes: [
          'https://www.googleapis.com/auth/calendar.events.readonly',
          'https://www.googleapis.com/auth/userinfo.email',
          'https://www.googleapis.com/auth/contacts.readonly',
        ].join(' '),
      },
    ]);
    const whereMock = jest.fn().mockReturnValue({ limit: limitMock });
    const fromMock = jest.fn().mockReturnValue({ where: whereMock });
    const selectMock = jest.fn().mockReturnValue({ from: fromMock });
    const service = new GoogleOAuthService(
      { db: { select: selectMock } } as never,
      configMock as never,
    );

    await expect(service.isConnected('user_123')).resolves.toEqual({
      connected: true,
      email: 'calendar@example.com',
      needsReauth: true,
    });
  });

  it('activates meeting-service calendar after Google connect', async () => {
    const service = new GoogleOAuthService(drizzleMock as never, {
      get: jest.fn((key: string) => {
        if (key === 'GOOGLE_CLIENT_ID') return 'client-id';
        if (key === 'GOOGLE_CLIENT_SECRET') return 'client-secret';
        if (key === 'MEETING_SERVICE_URL') return 'http://meeting-service';
        if (key === 'INTERNAL_SERVICE_KEY') return 'internal-key';
        return undefined;
      }),
    } as never);

    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      text: async () => '',
    });
    const originalFetch = global.fetch;
    global.fetch = fetchMock as unknown as typeof fetch;

    try {
      await (service as any).activateMeetingServiceCalendar('user-1', 'org-1');
    } finally {
      global.fetch = originalFetch;
    }

    expect(fetchMock).toHaveBeenCalledWith(
      'http://meeting-service/calendar/internal/register-watch',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          'Content-Type': 'application/json',
          'x-internal-service-key': 'internal-key',
        }),
        body: JSON.stringify({
          userId: 'user-1',
          organizationId: 'org-1',
        }),
      }),
    );
  });

  it('cleans up meeting-service calendar data on disconnect', async () => {
    const deleteWhere = jest.fn().mockResolvedValue(undefined);
    const service = new GoogleOAuthService(
      {
        db: {
          delete: jest.fn().mockReturnValue({
            where: deleteWhere,
          }),
        },
      } as never,
      {
        get: jest.fn((key: string) => {
          if (key === 'GOOGLE_CLIENT_ID') return 'client-id';
          if (key === 'GOOGLE_CLIENT_SECRET') return 'client-secret';
          if (key === 'MEETING_SERVICE_URL') return 'http://meeting-service';
          if (key === 'INTERNAL_SERVICE_KEY') return 'internal-key';
          return undefined;
        }),
      } as never,
    );

    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      text: async () => '',
    });
    const originalFetch = global.fetch;
    global.fetch = fetchMock as unknown as typeof fetch;

    try {
      await service.disconnect('user-1');
    } finally {
      global.fetch = originalFetch;
    }

    expect(deleteWhere).toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledWith(
      'http://meeting-service/calendar/internal/cleanup',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          'Content-Type': 'application/json',
          'x-user-id': 'user-1',
          'x-internal-service-key': 'internal-key',
        }),
      }),
    );
  });
});
