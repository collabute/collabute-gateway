import { GoogleOAuthService } from './google-oauth.service';

describe('GoogleOAuthService', () => {
  const drizzleMock = { db: {} };

  const configMock = {
    get: jest.fn((key: string) => {
      if (key === 'GOOGLE_CLIENT_ID') return 'client-id';
      if (key === 'GOOGLE_CLIENT_SECRET') return 'client-secret';
      return undefined;
    }),
  };

  it('generates auth URL with calendar and read-only contacts scopes', () => {
    const service = new GoogleOAuthService(drizzleMock as never, configMock as never);

    const { url } = service.getAuthUrl('user_123', 'http://127.0.0.1:3000/callback');
    const params = new URL(url).searchParams;

    const scope = params.get('scope');
    expect(scope).toBe(
      [
        'https://www.googleapis.com/auth/calendar.events.readonly',
        'https://www.googleapis.com/auth/contacts.readonly',
      ].join(' '),
    );
    expect(scope).not.toContain('gmail');
    expect(scope).not.toContain('userinfo');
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
    global.fetch = fetchMock as typeof fetch;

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
    global.fetch = fetchMock as typeof fetch;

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
