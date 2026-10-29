// `mcp_<id>` covers per-user remote MCP connectors (mcp_linear, ...).
export type MobileOAuthProvider = 'posthog' | 'notion' | 'teams' | `mcp_${string}`;
// `pending`: the grant is parked until the app claims it (remote MCP connectors).
export type OAuthCompletionStatus = 'success' | 'error' | 'pending';

const SAFE_ERROR_CODES = new Set([
  'access_denied',
  'consent_denied',
  'expired_or_invalid_state',
  'missing_code',
  'missing_params',
  'oauth_exchange_failed',
  'oauth_failed',
  'workspace_already_connected',
]);

/**
 * Builds the native OAuth completion URL the iOS app validates
 * (`collabute-mobile://integrations/oauth-complete?provider=…`).
 * `teams` is the callback provider (not org-settings `microsoft_teams`).
 * Provider errors are reduced to a small allow-list so descriptions, tokens,
 * and other upstream values can never cross into the application URL.
 */
export function mobileOAuthCompletionUri(
  provider: MobileOAuthProvider,
  status: OAuthCompletionStatus,
  error?: string,
  extra: Record<string, string> = {},
): string {
  const params = new URLSearchParams({ provider, status, ...extra });
  if (status === 'error') {
    params.set('error', safeOAuthErrorCode(error));
  }
  return `collabute-mobile://integrations/oauth-complete?${params.toString()}`;
}

export function safeOAuthErrorCode(error?: string): string {
  return error && SAFE_ERROR_CODES.has(error) ? error : 'oauth_failed';
}
