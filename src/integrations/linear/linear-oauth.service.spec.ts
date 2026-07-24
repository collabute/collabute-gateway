import type { ConfigService } from '@/core/config/config.service';
import type { DrizzleService } from '@/database/drizzle.service';
import type { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import type { WebhookRegistrationService } from '@/core/common/services/webhook-registration.service';
import type { InngestService } from '@/jobs/inngest/inngest.service';
import { LinearOAuthService } from './linear-oauth.service';

describe('LinearOAuthService web return', () => {
  const config = {
    get: jest.fn((key: string) => {
      const values: Record<string, string> = {
        LINEAR_CLIENT_ID: 'linear-client',
        LINEAR_CLIENT_SECRET: 'linear-secret',
        INTERNAL_SERVICE_KEY: 'state-secret',
        APP_URL: 'https://api.example.com',
        FRONTEND_URL: 'https://dev.collabute.ai/',
      };
      return values[key];
    }),
  } as unknown as ConfigService;

  const createService = () =>
    new LinearOAuthService(
      config,
      {} as DrizzleService,
      {} as TokenEncryptionService,
      {} as WebhookRegistrationService,
      {} as InngestService,
    );

  it('preserves a signed web target and returns success to the frontend', () => {
    const service = createService();
    const installUrl = new URL(service.getUserInstallUrl('org-1', 'user-1', { returnTo: 'web' }));
    const state = installUrl.searchParams.get('state');

    expect(state).toBeTruthy();
    expect(service.resolveCallbackRedirect('linear', 'success', undefined, state!)).toBe(
      'https://dev.collabute.ai/app/integrations?provider=linear&status=success',
    );
  });

  it('does not trust a web target added to a state without updating its signature', () => {
    const service = createService();
    const installUrl = new URL(service.getUserInstallUrl('org-1', 'user-1'));
    const state = installUrl.searchParams.get('state')!;
    const payload = JSON.parse(Buffer.from(state, 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >;
    const tampered = Buffer.from(JSON.stringify({ ...payload, returnTo: 'web' })).toString(
      'base64url',
    );

    expect(service.resolveCallbackRedirect('linear', 'error', 'access_denied', tampered)).toBe(
      'https://api.example.com/auth/oauth/complete?provider=linear&status=error&error=access_denied',
    );
  });

  it('returns a safe workspace-conflict result to the desktop app', () => {
    const service = createService();
    const installUrl = new URL(
      service.getUserInstallUrl('org-1', 'user-1', { returnTo: 'desktop' }),
    );
    const state = installUrl.searchParams.get('state');

    expect(state).toBeTruthy();
    expect(
      service.resolveCallbackRedirect(
        'linear',
        'error',
        'workspace_already_connected',
        state!,
      ),
    ).toBe(
      'collabute://open?provider=linear&status=error&error=workspace_already_connected&integration=linear',
    );
  });
});
