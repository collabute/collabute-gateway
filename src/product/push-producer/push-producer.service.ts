import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@/core/config/config.service';
import { PushTokensService } from '@/product/push-tokens/push-tokens.service';
import { APNsClient, type APNsClientConfig, type APNsPayload } from './apns-client';
import type { DeliverySummary, PushIntent } from './push-producer.types';

/**
 * Fan-out a logical `PushIntent` to every registered device for a user.
 *
 * Responsibilities:
 * - Resolve tokens via `PushTokensService`
 * - Shape payload for APNs (and FCM later)
 * - Deliver in parallel
 * - Delete tokens APNs says are invalid
 * - Swallow transient failures (logged) so callers (e.g. InboxService) never
 *   fail because of push trouble
 * - Silent no-op when APNs is not configured (dev environments)
 */
@Injectable()
export class PushProducerService implements OnModuleDestroy {
  private readonly logger = new Logger(PushProducerService.name);
  private readonly apnsClient: APNsClient | null;
  private readonly enabled: boolean;

  constructor(
    configService: ConfigService,
    private readonly pushTokens: PushTokensService,
  ) {
    const config = resolveAPNsConfig(configService);
    if (config) {
      this.apnsClient = new APNsClient(config);
      this.enabled = true;
      this.logger.log(`APNs push delivery enabled (host=${config.host}, bundle=${config.bundleId})`);
    } else {
      this.apnsClient = null;
      this.enabled = false;
      this.logger.warn('APNs push delivery disabled — missing APNS_* config. Set APNS_TEAM_ID, APNS_KEY_ID, APNS_KEY_PEM, APNS_BUNDLE_ID to enable.');
    }
  }

  onModuleDestroy(): void {
    this.apnsClient?.close();
  }

  /**
   * Deliver a `PushIntent` to all registered devices for the given user.
   * Never throws — errors are logged and reflected in the returned summary.
   */
  async deliver(intent: PushIntent): Promise<DeliverySummary> {
    const summary: DeliverySummary = {
      delivered: 0,
      invalidTokensRemoved: 0,
      transientFailures: 0,
      configErrors: 0,
      skippedNoTokens: false,
      skippedDisabled: false,
    };

    if (!this.enabled || !this.apnsClient) {
      summary.skippedDisabled = true;
      return summary;
    }

    const tokens = await this.pushTokens.tokensFor(intent.userId);
    if (tokens.length === 0) {
      summary.skippedNoTokens = true;
      return summary;
    }

    const iosTokens = tokens.filter((t) => t.platform === 'ios').map((t) => t.token);
    // FCM/android path will live alongside this dispatch in a follow-up.
    if (iosTokens.length === 0) {
      summary.skippedNoTokens = true;
      return summary;
    }

    const apnsPayload = shapeForAPNs(intent);
    const results = await Promise.all(
      iosTokens.map(async (token) => {
        try {
          return await this.apnsClient!.send(token, apnsPayload);
        } catch (err) {
          this.logger.error(`APNs send threw for user ${intent.userId}: ${(err as Error).message}`);
          return { kind: 'transient' as const, status: 0, reason: 'Exception', message: (err as Error).message };
        }
      }),
    );

    const invalidTokens: string[] = [];
    for (let i = 0; i < results.length; i++) {
      const r = results[i];
      const token = iosTokens[i];
      switch (r.kind) {
        case 'ok':
          summary.delivered++;
          break;
        case 'invalid-token':
          invalidTokens.push(token);
          this.logger.debug(`APNs invalid token for user ${intent.userId} (${r.reason}) — removing`);
          break;
        case 'rate-limited':
          summary.transientFailures++;
          this.logger.warn(`APNs rate-limited for user ${intent.userId}`);
          break;
        case 'config-error':
          summary.configErrors++;
          this.logger.error(`APNs config error: ${r.reason} — ${r.message}`);
          break;
        case 'transient':
          summary.transientFailures++;
          this.logger.warn(`APNs transient error (${r.status}/${r.reason}) for user ${intent.userId}: ${r.message}`);
          break;
        case 'unknown':
          summary.transientFailures++;
          this.logger.error(`APNs unknown error (${r.status}) for user ${intent.userId}: ${r.message}`);
          break;
      }
    }

    if (invalidTokens.length > 0) {
      await Promise.all(
        invalidTokens.map((token) =>
          this.pushTokens.delete({ userId: intent.userId, token }).catch((err) => {
            this.logger.error(`Failed to prune invalid token: ${(err as Error).message}`);
          }),
        ),
      );
      summary.invalidTokensRemoved = invalidTokens.length;
    }

    return summary;
  }
}

// MARK: - Helpers (exported for tests)

export function shapeForAPNs(intent: PushIntent): APNsPayload {
  const userInfo: Record<string, string | number | boolean | null> = {};
  if (intent.userInfo) {
    for (const [k, v] of Object.entries(intent.userInfo)) {
      userInfo[k] = v;
    }
  }
  if (intent.type) userInfo.type = intent.type;

  return {
    title: intent.title,
    body: intent.body,
    collapseId: intent.collapseId,
    userInfo,
    interruptionLevel: intent.interruptionLevel ?? 'active',
    threadId: intent.threadId,
    badge: intent.badge,
    sound: intent.sound,
    category: intent.type,
  };
}

export function resolveAPNsConfig(configService: ConfigService): APNsClientConfig | null {
  const teamId = configService.get('APNS_TEAM_ID') as string | undefined;
  const keyId = configService.get('APNS_KEY_ID') as string | undefined;
  const privateKeyPem = normalizeKey(configService.get('APNS_KEY_PEM') as string | undefined);
  const bundleId = configService.get('APNS_BUNDLE_ID') as string | undefined;
  const host = (configService.get('APNS_HOST') as string | undefined) ?? 'api.sandbox.push.apple.com';

  if (!teamId || !keyId || !privateKeyPem || !bundleId) {
    return null;
  }
  return { teamId, keyId, privateKeyPem, bundleId, host };
}

/**
 * Accept both native multiline PEM and single-line PEM with literal `\n`
 * escapes (how most cloud secret stores emit them).
 */
function normalizeKey(raw: string | undefined): string | undefined {
  if (!raw) return raw;
  if (raw.includes('-----BEGIN') && raw.includes('\\n') && !raw.includes('\n')) {
    return raw.replace(/\\n/g, '\n');
  }
  return raw;
}
