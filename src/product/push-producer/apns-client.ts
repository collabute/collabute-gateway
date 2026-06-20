import http2 from 'node:http2';
import crypto from 'node:crypto';

/**
 * Token-authenticated APNs HTTP/2 client.
 *
 * Uses .p8 ES256 auth keys (no certs). Reuses a single HTTP/2 session per
 * host — APNs encourages long-lived connections. JWTs are regenerated every
 * 45 minutes (APNs rejects tokens older than 60 min).
 *
 * Errors are classified so the caller can decide whether to delete a token
 * (unregistered / bad-token), retry later (rate-limit / 5xx), or log and move
 * on (config errors).
 *
 * This class intentionally owns no database state — `PushProducerService`
 * does the token lookup and post-delivery cleanup.
 */
export interface APNsClientConfig {
  teamId: string;
  keyId: string;
  /** PEM-encoded EC PKCS#8 key (the content of the .p8 file). */
  privateKeyPem: string;
  bundleId: string;
  /** `api.push.apple.com` (prod) or `api.sandbox.push.apple.com`. */
  host: string;
  /** Seconds to wait for APNs to respond before aborting. */
  requestTimeoutMs?: number;
}

export interface APNsPayload {
  /** Title in the alert banner. */
  title: string;
  /** Body text in the alert. */
  body: string;
  /** Category identifier (for notification actions). */
  category?: string;
  /** Unique ID to dedupe across pushes. Becomes the `apns-collapse-id` header. */
  collapseId?: string;
  /** Custom user-info fields — surfaced to the client via `userInfo`. */
  userInfo?: Record<string, string | number | boolean | null>;
  /** Interruption level — "active" (default), "time-sensitive", "passive", "critical". */
  interruptionLevel?: 'active' | 'time-sensitive' | 'passive' | 'critical';
  /** Thread identifier — groups related pushes in the notification center. */
  threadId?: string;
  /** Unread badge count. */
  badge?: number;
  /** `.caf` filename or `default` for the default sound. */
  sound?: string;
}

export type APNsDeliveryResult =
  | { kind: 'ok'; apnsId?: string }
  | { kind: 'invalid-token'; reason: string }
  | { kind: 'config-error'; reason: string; message: string }
  | { kind: 'rate-limited'; retryAfterSec?: number }
  | { kind: 'transient'; status: number; reason: string; message: string }
  | { kind: 'unknown'; status: number; message: string };

export class APNsClient {
  private session: http2.ClientHttp2Session | null = null;
  private sessionError: Error | null = null;
  private jwt: string | null = null;
  private jwtIssuedAt: number = 0;

  constructor(private readonly config: APNsClientConfig) {}

  /**
   * Deliver one notification to one device token. Returns a classified
   * result so the caller can delete, retry, or log appropriately.
   */
  async send(token: string, payload: APNsPayload): Promise<APNsDeliveryResult> {
    const session = this.ensureSession();

    const body = Buffer.from(JSON.stringify(buildNotificationBody(payload)));
    const headers: http2.OutgoingHttpHeaders = {
      ':method': 'POST',
      ':path': `/3/device/${token}`,
      'authorization': `bearer ${this.getJwt()}`,
      'apns-topic': this.config.bundleId,
      'apns-push-type': 'alert',
      'apns-priority': '10',
      'apns-expiration': '0',
      'content-type': 'application/json',
      'content-length': body.length.toString(),
    };
    if (payload.collapseId) {
      headers['apns-collapse-id'] = payload.collapseId.slice(0, 64);
    }

    return new Promise<APNsDeliveryResult>((resolve) => {
      const req = session.request(headers);
      const chunks: Buffer[] = [];
      let status = 0;
      let apnsId: string | undefined;
      let settled = false;

      const settle = (result: APNsDeliveryResult) => {
        if (settled) return;
        settled = true;
        resolve(result);
      };

      const timeout = setTimeout(() => {
        req.close(http2.constants.NGHTTP2_CANCEL);
        settle({ kind: 'transient', status: 0, reason: 'Timeout', message: 'APNs request timed out' });
      }, this.config.requestTimeoutMs ?? 10_000);

      req.on('response', (responseHeaders) => {
        status = Number(responseHeaders[':status'] ?? 0);
        apnsId = responseHeaders['apns-id'] as string | undefined;
      });
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        clearTimeout(timeout);
        const raw = Buffer.concat(chunks).toString('utf-8');
        let json: { reason?: string; timestamp?: number } | null = null;
        try { json = raw ? JSON.parse(raw) : null; } catch { /* ignore */ }
        settle(classify(status, json?.reason, raw, apnsId));
      });
      req.on('error', (err) => {
        clearTimeout(timeout);
        settle({ kind: 'transient', status: 0, reason: 'StreamError', message: err.message });
      });

      req.end(body);
    });
  }

  close(): void {
    this.session?.close();
    this.session = null;
    this.jwt = null;
  }

  // MARK: - HTTP/2 session management

  private ensureSession(): http2.ClientHttp2Session {
    if (this.session && !this.session.closed && !this.session.destroyed) {
      return this.session;
    }
    this.session?.destroy();
    const session = http2.connect(`https://${this.config.host}`);
    session.on('error', (err) => { this.sessionError = err; });
    session.on('goaway', () => { this.session?.close(); this.session = null; });
    session.on('close', () => { this.session = null; });
    this.session = session;
    return session;
  }

  // MARK: - JWT

  /**
   * Cached provider token. APNs rejects tokens older than 60 min and issues a
   * harder `ExpiredProviderToken` error; we rotate at 45 min for safety.
   */
  private getJwt(): string {
    const now = Math.floor(Date.now() / 1000);
    if (this.jwt && now - this.jwtIssuedAt < 45 * 60) {
      return this.jwt;
    }
    const header = base64Url(JSON.stringify({
      alg: 'ES256',
      kid: this.config.keyId,
      typ: 'JWT',
    }));
    const claims = base64Url(JSON.stringify({
      iss: this.config.teamId,
      iat: now,
    }));
    const signingInput = `${header}.${claims}`;
    const signature = crypto.sign('sha256', Buffer.from(signingInput), {
      key: this.config.privateKeyPem,
      dsaEncoding: 'ieee-p1363',
    });
    const jwt = `${signingInput}.${signature.toString('base64url')}`;
    this.jwt = jwt;
    this.jwtIssuedAt = now;
    return jwt;
  }
}

// MARK: - Helpers (exported for unit tests)

export function buildNotificationBody(payload: APNsPayload): Record<string, unknown> {
  const aps: Record<string, unknown> = {
    alert: { title: payload.title, body: payload.body },
  };
  if (payload.sound)              aps.sound = payload.sound;
  if (payload.badge != null)      aps.badge = payload.badge;
  if (payload.category)           aps.category = payload.category;
  if (payload.interruptionLevel)  aps['interruption-level'] = payload.interruptionLevel;
  if (payload.threadId)           aps['thread-id'] = payload.threadId;

  const body: Record<string, unknown> = { aps };
  if (payload.userInfo) {
    for (const [k, v] of Object.entries(payload.userInfo)) {
      if (k === 'aps') continue;
      body[k] = v;
    }
  }
  return body;
}

export function classify(
  status: number,
  reason: string | undefined,
  rawBody: string,
  apnsId: string | undefined,
): APNsDeliveryResult {
  if (status >= 200 && status < 300) {
    return { kind: 'ok', apnsId };
  }
  const reasonStr = reason ?? 'Unknown';
  switch (reason) {
    case 'Unregistered':
    case 'BadDeviceToken':
    case 'DeviceTokenNotForTopic':
      return { kind: 'invalid-token', reason: reasonStr };
    case 'BadCertificate':
    case 'BadCertificateEnvironment':
    case 'InvalidProviderToken':
    case 'ExpiredProviderToken':
    case 'MissingProviderToken':
    case 'BadTopic':
    case 'TopicDisallowed':
      return { kind: 'config-error', reason: reasonStr, message: rawBody || 'Config error' };
    case 'TooManyRequests':
      return { kind: 'rate-limited' };
  }
  if (status === 429) {
    return { kind: 'rate-limited' };
  }
  if (status >= 500 && status < 600) {
    return { kind: 'transient', status, reason: reasonStr, message: rawBody || `HTTP ${status}` };
  }
  return { kind: 'unknown', status, message: rawBody || `HTTP ${status}` };
}

function base64Url(input: string | Buffer): string {
  return Buffer.from(input).toString('base64url');
}
