import { mobileOAuthCompletionUri, safeOAuthErrorCode } from './mobile-oauth-return.util';

describe('mobileOAuthCompletionUri', () => {
  it('uses the oauth-complete path with a provider query and a non-sensitive success status', () => {
    expect(mobileOAuthCompletionUri('posthog', 'success')).toBe(
      'collabute-mobile://integrations/oauth-complete?provider=posthog&status=success',
    );
    expect(mobileOAuthCompletionUri('notion', 'success')).toBe(
      'collabute-mobile://integrations/oauth-complete?provider=notion&status=success',
    );
    expect(mobileOAuthCompletionUri('teams', 'success')).toBe(
      'collabute-mobile://integrations/oauth-complete?provider=teams&status=success',
    );
  });

  it('passes allow-listed error codes only', () => {
    expect(mobileOAuthCompletionUri('notion', 'error', 'access_denied')).toBe(
      'collabute-mobile://integrations/oauth-complete?provider=notion&status=error&error=access_denied',
    );
    expect(mobileOAuthCompletionUri('teams', 'error', 'consent_denied')).toBe(
      'collabute-mobile://integrations/oauth-complete?provider=teams&status=error&error=consent_denied',
    );
    expect(
      mobileOAuthCompletionUri('posthog', 'error', 'token=secret&error_description=private'),
    ).toBe(
      'collabute-mobile://integrations/oauth-complete?provider=posthog&status=error&error=oauth_failed',
    );
  });
});

describe('safeOAuthErrorCode', () => {
  it('maps missing and unknown provider errors to a generic code', () => {
    expect(safeOAuthErrorCode()).toBe('oauth_failed');
    expect(safeOAuthErrorCode('untrusted')).toBe('oauth_failed');
  });
});
