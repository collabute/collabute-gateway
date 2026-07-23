import { GmailOAuthService } from './gmail-oauth.service';

describe('GmailOAuthService', () => {
  const createService = (allowlist = 'behrooz@collabute.com') => {
    const config = {
      get: jest.fn((key: string) => {
        const values: Record<string, string> = {
          GOOGLE_GMAIL_WEB_CLIENT_ID: 'gmail-web-client-id',
          GOOGLE_GMAIL_WEB_CLIENT_SECRET: 'gmail-web-client-secret',
          APP_URL: 'https://gateway.example',
          FRONTEND_URL: 'https://app.example/',
          INTERNAL_SERVICE_KEY: 'internal-service-key',
          GMAIL_DEMO_ALLOWED_WORKOS_EMAILS: allowlist,
        };
        return values[key];
      }),
    };
    const drizzle = { db: {} };
    const tokenEncryption = {
      encrypt: jest.fn((value: string) => `encrypted:${value}`),
      decrypt: jest.fn((value: string) => value.replace('encrypted:', '')),
    };
    const notifications = { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() };

    return new GmailOAuthService(
      drizzle as never,
      config as never,
      tokenEncryption as never,
      notifications as never,
    );
  };

  it('exposes Gmail only to the configured WorkOS account', () => {
    const service = createService('BEHROOZ@COLLABUTE.COM, teammate@collabute.com');

    expect(service.isAvailableForWorkosEmail('behrooz@collabute.com')).toBe(true);
    expect(service.isAvailableForWorkosEmail(' Behrooz@Collabute.com ')).toBe(true);
    expect(service.isAvailableForWorkosEmail('other@collabute.com')).toBe(false);
  });

  it('generates a Gmail-only authorization request after the WorkOS gate', () => {
    const service = createService();
    const { url, state } = service.getAuthUrl('user_123', 'behrooz@collabute.com');
    const params = new URL(url).searchParams;
    const decodedState = JSON.parse(Buffer.from(state, 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >;

    expect(params.get('client_id')).toBe('gmail-web-client-id');
    expect(params.get('redirect_uri')).toBe(
      'https://gateway.example/api/gmail-oauth/oauth/callback',
    );
    expect(params.get('scope')).toBe('https://www.googleapis.com/auth/gmail.readonly');
    expect(params.get('state')).toBe(state);
    expect(decodedState).not.toHaveProperty('workosEmail');
    expect(() => service.getAuthUrl('user_456', 'other@collabute.com')).toThrow(
      'Gmail verification demo is not enabled for this WorkOS account',
    );
  });

  it('rejects tampered callback state before exchanging a Gmail authorization code', async () => {
    const service = createService();
    const { state } = service.getAuthUrl('user_123', 'behrooz@collabute.com');
    const parsed = JSON.parse(Buffer.from(state, 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >;
    parsed.userId = 'another-user';
    const tamperedState = Buffer.from(JSON.stringify(parsed)).toString('base64url');

    await expect(service.handleCallback({ code: 'auth-code', state: tamperedState })).resolves.toBe(
      'https://app.example/app/integrations?provider=gmail&status=error&error=expired_or_invalid_state',
    );
  });

  it('returns an unavailable status without reading Gmail credentials for other WorkOS accounts', async () => {
    const service = createService();

    await expect(service.getStatus('user_456', 'other@collabute.com')).resolves.toEqual({
      available: false,
      connected: false,
    });
  });
});
