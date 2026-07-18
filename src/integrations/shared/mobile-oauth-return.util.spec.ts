import { mobileOAuthCompletionUri, safeOAuthErrorCode } from './mobile-oauth-return.util';

describe('mobileOAuthCompletionUri', () => {
  it('uses fixed provider paths and a non-sensitive success status', () => {
    expect(mobileOAuthCompletionUri('posthog', 'success')).toBe(
      'collabute-mobile://integrations/posthog?status=success',
    );
    expect(mobileOAuthCompletionUri('notion', 'success')).toBe(
      'collabute-mobile://integrations/notion?status=success',
    );
  });

  it('passes allow-listed error codes only', () => {
    expect(mobileOAuthCompletionUri('notion', 'error', 'access_denied')).toBe(
      'collabute-mobile://integrations/notion?status=error&error=access_denied',
    );
    expect(
      mobileOAuthCompletionUri('posthog', 'error', 'token=secret&error_description=private'),
    ).toBe('collabute-mobile://integrations/posthog?status=error&error=oauth_failed');
  });
});

describe('safeOAuthErrorCode', () => {
  it('maps missing and unknown provider errors to a generic code', () => {
    expect(safeOAuthErrorCode()).toBe('oauth_failed');
    expect(safeOAuthErrorCode('untrusted')).toBe('oauth_failed');
  });
});
