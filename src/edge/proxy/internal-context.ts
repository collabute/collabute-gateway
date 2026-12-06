import { createHash, createHmac, timingSafeEqual } from 'crypto';

export const INTERNAL_CONTEXT_HEADER = 'x-collabute-internal-context';
export const INTERNAL_CONTEXT_TTL_MS = 60_000;

export type InternalContextPayload = {
  version?: 2;
  audience?: string;
  method?: string;
  path?: string;
  jti?: string;
  userId?: string;
  organizationId?: string;
  userEmail?: string;
  userName?: string | null;
  organizationName?: string;
  userRole?: string;
  userPermissions?: string;
  captureSurface?: 'WEB' | 'DESKTOP' | 'BROWSER_EXTENSION' | 'LEGACY';
  captureClientSessionId?: string;
  captureInstallationIdSha256?: string;
  captureMembershipId?: string;
  captureProvenanceVersion?: number;
  captureProvenanceExpiresAt?: number;
  captureBinding?: string;
  /** The connection comes from Flow in Chrome (agent browser calls only). */
  clientSurface?: 'browser-extension';
  browserInstallationId?: string;
  requestId: string;
  iat: number;
  exp: number;
};

export function buildCaptureContextBinding(input: {
  userId: string;
  organizationId: string;
  membershipId: string;
  clientSessionId: string;
  version: number;
}): string {
  return createHash('sha256')
    .update(
      [
        input.userId,
        input.organizationId,
        input.membershipId,
        input.clientSessionId,
        String(input.version),
      ].join('\u0000'),
    )
    .digest('hex');
}

function base64UrlEncode(input: string): string {
  return Buffer.from(input, 'utf8').toString('base64url');
}

export function signInternalContext(payload: InternalContextPayload, secret: string): string {
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const signature = createHmac('sha256', secret).update(encodedPayload).digest('base64url');
  return `${encodedPayload}.${signature}`;
}

/** Caller identity read from a verified internal context header. */
export type VerifiedInternalContext = {
  userId: string;
  organizationId: string;
};

/** Allowed clock skew between services when checking `iat`. */
const INTERNAL_CONTEXT_CLOCK_SKEW_MS = 30_000;

/**
 * Verifies an `x-collabute-internal-context` header that another service
 * signed with INTERNAL_SERVICE_KEY (`base64url(payload).base64url(hmac)`).
 * Returns the caller's user and organization, or null when the signature,
 * expiry or identity is missing or wrong.
 */
export function verifyInternalContext(
  header: string | string[] | undefined,
  secret: string | undefined,
  now = Date.now(),
): VerifiedInternalContext | null {
  if (!secret || typeof header !== 'string') return null;

  const parts = header.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const [encodedPayload, signature] = parts;

  const expected = Buffer.from(
    createHmac('sha256', secret).update(encodedPayload).digest('base64url'),
  );
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;

  let payload: Partial<InternalContextPayload>;
  try {
    payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!payload || typeof payload !== 'object') return null;

  const { userId, organizationId, iat, exp } = payload;
  if (typeof exp !== 'number' || exp <= now) return null;
  if (typeof iat !== 'number' || iat > now + INTERNAL_CONTEXT_CLOCK_SKEW_MS) return null;
  if (exp - iat > INTERNAL_CONTEXT_TTL_MS) return null;
  if (typeof userId !== 'string' || !userId) return null;
  if (typeof organizationId !== 'string' || !organizationId) return null;

  return { userId, organizationId };
}
