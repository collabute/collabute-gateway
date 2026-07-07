import { createHash, randomBytes } from 'crypto';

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
