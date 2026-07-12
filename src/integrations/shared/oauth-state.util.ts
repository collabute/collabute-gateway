import { createHash, randomBytes } from 'crypto';

export type OAuthReturnTarget = 'mobile' | 'web';

// Base64url secrets never contain `.`, so this marker is unambiguous while
// leaving the state cryptographically opaque. The complete value is hashed in
// the pending OAuth row; changing the marker invalidates the state lookup.
const MOBILE_RETURN_MARKER = '.mobile';
const WEB_RETURN_MARKER = '.web';

/**
 * Hashes an OAuth `state` (or similar one-time secret) for storage. Every
 * OAuth flow in this repo persists only this hash alongside the pending
 * authorization row, then re-hashes the value the provider echoes back on
 * callback to look it up -- the raw value is never stored, only handed to
 * the provider and back.
 */
export function hashOAuthSecret(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** Generates a cryptographically random OAuth `state` parameter. */
export function generateOAuthState(): string {
  return randomBytes(32).toString('base64url');
}

/**
 * Generates an opaque state whose fixed return target is integrity-bound by
 * the same stored state hash. No callback URL is accepted from the caller.
 */
export function generateBoundOAuthState(returnTo?: OAuthReturnTarget): string {
  const state = generateOAuthState();
  if (returnTo === 'mobile') return `${state}${MOBILE_RETURN_MARKER}`;
  if (returnTo === 'web') return `${state}${WEB_RETURN_MARKER}`;
  return state;
}

/**
 * Reads the return target only after the caller has matched the full state
 * against its stored hash. Never call this on an unvalidated callback value.
 */
export function returnTargetFromValidatedOAuthState(
  validatedState: string,
): OAuthReturnTarget | undefined {
  if (validatedState.endsWith(MOBILE_RETURN_MARKER)) return 'mobile';
  if (validatedState.endsWith(WEB_RETURN_MARKER)) return 'web';
  return undefined;
}
