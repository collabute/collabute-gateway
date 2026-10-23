import { createHash, createHmac } from 'crypto';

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
