import { createVerify } from 'node:crypto';

export type SnsMessageType = 'Notification' | 'SubscriptionConfirmation' | 'UnsubscribeConfirmation';

export interface SnsEnvelope {
  Type: SnsMessageType;
  MessageId: string;
  TopicArn: string;
  Message: string;
  Timestamp: string;
  SignatureVersion: string;
  Signature: string;
  SigningCertURL: string;
  Subject?: string;
  SubscribeURL?: string;
  Token?: string;
}

const MESSAGE_TYPES = new Set<string>(['Notification', 'SubscriptionConfirmation', 'UnsubscribeConfirmation']);
const REQUIRED_FIELDS = [
  'MessageId',
  'TopicArn',
  'Message',
  'Timestamp',
  'SignatureVersion',
  'Signature',
  'SigningCertURL',
] as const;
const SNS_HOST = /^sns\.[a-z0-9-]+\.amazonaws\.com$/;
const MAX_CACHED_CERTIFICATES = 20;

/** Accepts the raw text/plain body SNS posts, or an already-parsed object. */
export function parseSnsEnvelope(body: unknown): SnsEnvelope | null {
  let value = body;
  if (typeof value === 'string' || Buffer.isBuffer(value)) {
    try {
      value = JSON.parse(value.toString());
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  if (typeof record.Type !== 'string' || !MESSAGE_TYPES.has(record.Type)) return null;
  for (const field of REQUIRED_FIELDS) {
    if (typeof record[field] !== 'string') return null;
  }
  for (const field of ['Subject', 'SubscribeURL', 'Token']) {
    if (record[field] !== undefined && record[field] !== null && typeof record[field] !== 'string') {
      return null;
    }
  }
  return record as unknown as SnsEnvelope;
}

/** The canonical string SNS signs, per message type. */
export function snsStringToSign(message: SnsEnvelope): string {
  const keys =
    message.Type === 'Notification'
      ? (['Message', 'MessageId', 'Subject', 'Timestamp', 'TopicArn', 'Type'] as const)
      : (['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type'] as const);
  return keys
    .filter((key) => typeof message[key] === 'string')
    .map((key) => `${key}\n${message[key]}\n`)
    .join('');
}

/** True for an https URL on an SNS regional endpoint (sns.<region>.amazonaws.com). */
export function isSnsUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && SNS_HOST.test(parsed.hostname) && !parsed.port;
  } catch {
    return false;
  }
}

export type CertificateFetcher = (url: string) => Promise<string>;

async function fetchCertificate(url: string): Promise<string> {
  const response = await fetch(url, { signal: AbortSignal.timeout(5_000), redirect: 'error' });
  if (!response.ok) throw new Error(`SNS signing certificate fetch failed: ${response.status}`);
  const pem = await response.text();
  if (!pem.includes('-----BEGIN CERTIFICATE-----')) {
    throw new Error('SNS signing certificate is not a PEM certificate');
  }
  return pem;
}

/**
 * Verifies SNS message signatures (SignatureVersion 1 = SHA1, 2 = SHA256)
 * against the signing certificate, which must come from an SNS endpoint.
 */
export class SnsMessageVerifier {
  private readonly certificates = new Map<string, Promise<string>>();

  constructor(private readonly fetcher: CertificateFetcher = fetchCertificate) {}

  async verify(message: SnsEnvelope): Promise<boolean> {
    if (!isSnsUrl(message.SigningCertURL)) return false;
    if (!new URL(message.SigningCertURL).pathname.endsWith('.pem')) return false;
    const algorithm =
      message.SignatureVersion === '1'
        ? 'RSA-SHA1'
        : message.SignatureVersion === '2'
          ? 'RSA-SHA256'
          : null;
    if (!algorithm) return false;

    const certificate = await this.certificate(message.SigningCertURL);
    try {
      return createVerify(algorithm)
        .update(snsStringToSign(message), 'utf8')
        .verify(certificate, message.Signature, 'base64');
    } catch {
      return false;
    }
  }

  private certificate(url: string): Promise<string> {
    const cached = this.certificates.get(url);
    if (cached) return cached;
    if (this.certificates.size >= MAX_CACHED_CERTIFICATES) this.certificates.clear();
    const pending = this.fetcher(url);
    this.certificates.set(url, pending);
    pending.catch(() => this.certificates.delete(url));
    return pending;
  }
}
