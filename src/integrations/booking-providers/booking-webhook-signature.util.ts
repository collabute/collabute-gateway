import { createHmac, timingSafeEqual } from 'crypto';

export const CALENDLY_SIGNATURE_TOLERANCE_SECONDS = 5 * 60;

function safeEqualHex(expectedHex: string, receivedHex: string): boolean {
  if (!/^[0-9a-f]+$/i.test(receivedHex)) return false;
  const expected = Buffer.from(expectedHex, 'hex');
  const received = Buffer.from(receivedHex, 'hex');
  return expected.length === received.length && timingSafeEqual(expected, received);
}

function parseCalendlySignature(header: string): { timestamp: number; signature: string } | null {
  let timestamp: string | undefined;
  let signature: string | undefined;
  for (const part of header.split(',')) {
    const [key, ...rest] = part.trim().split('=');
    const value = rest.join('=');
    if (key === 't') timestamp = value;
    if (key === 'v1') signature = value;
  }
  if (!timestamp || !signature || !/^\d+$/.test(timestamp)) return null;
  return { timestamp: Number(timestamp), signature };
}

/**
 * Verifies `Calendly-Webhook-Signature: t=<unix>,v1=<hex>` where v1 is
 * HMAC-SHA256(`${t}.${rawBody}`) under one of the candidate signing keys.
 */
export function verifyCalendlySignature(input: {
  header: string | undefined;
  rawBody: Buffer;
  signingKeys: string[];
  nowMs?: number;
}): boolean {
  if (!input.header || input.signingKeys.length === 0) return false;
  const parsed = parseCalendlySignature(input.header);
  if (!parsed) return false;

  const nowSeconds = Math.floor((input.nowMs ?? Date.now()) / 1000);
  if (Math.abs(nowSeconds - parsed.timestamp) > CALENDLY_SIGNATURE_TOLERANCE_SECONDS) {
    return false;
  }

  const signedPayload = Buffer.concat([Buffer.from(`${parsed.timestamp}.`, 'utf8'), input.rawBody]);
  return input.signingKeys.some((key) =>
    safeEqualHex(createHmac('sha256', key).update(signedPayload).digest('hex'), parsed.signature),
  );
}

/** Verifies `X-Cal-Signature-256: <hex HMAC-SHA256(rawBody)>`. */
export function verifyCalcomSignature(input: {
  header: string | undefined;
  rawBody: Buffer;
  secret: string | null;
}): boolean {
  if (!input.header || !input.secret) return false;
  const received = input.header.trim().replace(/^sha256=/i, '');
  return safeEqualHex(
    createHmac('sha256', input.secret).update(input.rawBody).digest('hex'),
    received,
  );
}
