import type { ConfigService } from '@/core/config/config.service';
import type { DrizzleService } from '@/database/drizzle.service';
import type { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import type { PermissionsService } from '@/identity/permissions/permissions.service';
import { VercelOAuthService } from './vercel-oauth.service';

describe('VercelOAuthService web return', () => {
  const config = {
    get: jest.fn((key: string) => {
      const values: Record<string, string> = {
        VERCEL_CLIENT_ID: 'vercel-client',
        VERCEL_CLIENT_SECRET: 'vercel-secret',
        VERCEL_INTEGRATION_SLUG: 'collabute',
        INTERNAL_SERVICE_KEY: 'state-secret',
        APP_URL: 'https://api.example.com',
        FRONTEND_URL: 'https://dev.collabute.ai/',
      };
      return values[key];
    }),
  } as unknown as ConfigService;

  const createService = () =>
    new VercelOAuthService(
      config,
      {} as DrizzleService,
      {} as TokenEncryptionService,
      {} as PermissionsService,
    );

  it('preserves a signed web target and returns success to the frontend', () => {
    const service = createService();
    const installUrl = new URL(service.getInstallUrl('org-1', 'user-1', { returnTo: 'web' }));
    const state = installUrl.searchParams.get('state');
    const successRedirect = (
      service as unknown as {
        resolveSuccessRedirect(next?: string, returnTo?: 'mobile' | 'web'): string;
      }
    ).resolveSuccessRedirect('https://vercel.com/dashboard', 'web');

    expect(state).toBeTruthy();
    expect(successRedirect).toBe(
      'https://dev.collabute.ai/app/integrations?provider=vercel&status=success',
    );
    expect(service.resolveErrorRedirect('access_denied', state!)).toBe(
      'https://dev.collabute.ai/app/integrations?provider=vercel&status=error&error=access_denied',
    );
  });

  it('does not trust a modified signed state', () => {
    const service = createService();
    const installUrl = new URL(service.getInstallUrl('org-1', 'user-1'));
    const state = installUrl.searchParams.get('state')!;
    const [payload, signature] = state.split('.');
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >;
    const tamperedPayload = Buffer.from(JSON.stringify({ ...decoded, returnTo: 'web' })).toString(
      'base64url',
    );

    expect(service.resolveErrorRedirect('access_denied', `${tamperedPayload}.${signature}`)).toBe(
      'https://api.example.com/auth/oauth/complete?provider=vercel&status=error&error=access_denied',
    );
  });
});
