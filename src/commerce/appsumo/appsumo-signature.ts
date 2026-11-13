import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * AppSumo webhook signature (webhook__security): hex HMAC-SHA256 of the
 * X-Appsumo-Timestamp header followed by the raw request body, keyed with the
 * partner's API key.
 */
export function signAppSumoPayload(privateKey: string, timestamp: string, rawBody: Buffer): string {
  return createHmac('sha256', privateKey)
    .update(Buffer.concat([Buffer.from(timestamp, 'utf8'), rawBody]))
    .digest('hex');
}

export function verifyAppSumoSignature(input: {
  privateKey: string;
  timestamp: string | undefined;
  signature: string | undefined;
  rawBody: Buffer;
}): boolean {
  const { privateKey, timestamp, signature, rawBody } = input;
  if (!timestamp || !signature) return false;
  const expected = Buffer.from(signAppSumoPayload(privateKey, timestamp, rawBody), 'utf8');
  const received = Buffer.from(signature.trim().toLowerCase(), 'utf8');
  return expected.length === received.length && timingSafeEqual(expected, received);
}
