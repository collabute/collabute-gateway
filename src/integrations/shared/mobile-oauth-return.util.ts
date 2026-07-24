export type MobileOAuthProvider = 'posthog' | 'notion';
export type OAuthCompletionStatus = 'success' | 'error';

const SAFE_ERROR_CODES = new Set([
  'access_denied',
  'expired_or_invalid_state',
  'missing_code',
  'missing_params',
  'oauth_exchange_failed',
  'oauth_failed',
  'workspace_already_connected',
]);

/**
 * Builds one of the two compile-time-fixed native destinations. Provider
 * errors are reduced to a small allow-list so descriptions, tokens, and other
 * upstream values can never cross into the application URL.
 */
export function mobileOAuthCompletionUri(
  provider: MobileOAuthProvider,
  status: OAuthCompletionStatus,
  error?: string,
): string {
  const params = new URLSearchParams({ status });
  if (status === 'error') {
    params.set('error', safeOAuthErrorCode(error));
  }
  return `collabute-mobile://integrations/${provider}?${params.toString()}`;
}

export function safeOAuthErrorCode(error?: string): string {
  return error && SAFE_ERROR_CODES.has(error) ? error : 'oauth_failed';
}
