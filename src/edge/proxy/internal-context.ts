import { createHmac } from 'crypto';

export const INTERNAL_CONTEXT_HEADER = 'x-collabute-internal-context';
export const INTERNAL_CONTEXT_TTL_MS = 60_000;

export type InternalContextPayload = {
  userId?: string;
  organizationId?: string;
  userEmail?: string;
  userName?: string | null;
  organizationName?: string;
  userRole?: string;
  userPermissions?: string;
  requestId: string;
  iat: number;
  exp: number;
};

function base64UrlEncode(input: string): string {
  return Buffer.from(input, 'utf8').toString('base64url');
}

export function signInternalContext(payload: InternalContextPayload, secret: string): string {
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const signature = createHmac('sha256', secret).update(encodedPayload).digest('base64url');
  return `${encodedPayload}.${signature}`;
}
