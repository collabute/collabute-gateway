import type { ConfigService } from '@/core/config/config.service';
import type { DrizzleService } from '@/database/drizzle.service';
import type { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import type { WebhookRegistrationService } from '@/core/common/services/webhook-registration.service';
import type { InngestService } from '@/jobs/inngest/inngest.service';
import { JiraOAuthService } from './jira-oauth.service';

describe('JiraOAuthService web return', () => {
  const config = {
    get: jest.fn((key: string) => {
      const values: Record<string, string> = {
        JIRA_CLIENT_ID: 'jira-client',
        JIRA_CLIENT_SECRET: 'jira-secret',
        INTERNAL_SERVICE_KEY: 'state-secret',
        APP_URL: 'https://api.example.com',
        FRONTEND_URL: 'https://dev.collabute.ai/',
      };
      return values[key];
    }),
  } as unknown as ConfigService;

  const createService = () =>
    new JiraOAuthService(
      config,
      {} as DrizzleService,
      {} as TokenEncryptionService,
      {} as WebhookRegistrationService,
      {} as InngestService,
    );

  it('preserves a signed web target and returns success to the frontend', () => {
    const service = createService();
    const installUrl = new URL(service.getInstallUrl('org-1', 'user-1', { returnTo: 'web' }));
    const state = installUrl.searchParams.get('state');

    expect(state).toBeTruthy();
    expect(service.resolveCallbackRedirect('success', undefined, state!)).toBe(
      'https://dev.collabute.ai/app/integrations?provider=jira&status=success',
    );
  });

  it('returns a safe error code to the frontend', () => {
    const service = createService();
    const installUrl = new URL(service.getInstallUrl('org-1', 'user-1', { returnTo: 'web' }));

    expect(
      service.resolveCallbackRedirect(
        'error',
        'token=secret&error_description=private',
        installUrl.searchParams.get('state')!,
      ),
    ).toBe(
      'https://dev.collabute.ai/app/integrations?provider=jira&status=error&error=oauth_failed',
    );
  });
});
