import { describe, it, expect, beforeEach } from 'bun:test';
import { PushProducerService, shapeForAPNs } from './push-producer.service';
import type { PushIntent } from './push-producer.types';
import type { ConfigService } from '@/config/config.service';
import type { PushTokensService } from '@/push-tokens/push-tokens.service';

describe('shapeForAPNs', () => {
  it('promotes `type` into userInfo and sets interruptionLevel default', () => {
    const intent: PushIntent = {
      userId: 'u1',
      title: 'Hi',
      body: 'There',
      type: 'meeting_ready',
      userInfo: { meetingId: 'm1' },
    };
    const p = shapeForAPNs(intent);
    expect(p.userInfo).toEqual({ meetingId: 'm1', type: 'meeting_ready' });
    expect(p.interruptionLevel).toBe('active');
    expect(p.category).toBe('meeting_ready');
  });

  it('threads badge, sound, threadId, collapseId through', () => {
    const p = shapeForAPNs({
      userId: 'u1',
      title: 't',
      body: 'b',
      badge: 5,
      sound: 'default',
      threadId: 'x',
      collapseId: 'abc',
    });
    expect(p.badge).toBe(5);
    expect(p.sound).toBe('default');
    expect(p.threadId).toBe('x');
    expect(p.collapseId).toBe('abc');
  });
});

describe('PushProducerService.deliver', () => {
  const configMock = (values: Record<string, string | undefined>): ConfigService =>
    ({ get: (key: string) => values[key] } as unknown as ConfigService);

  const tokensMock = (tokens: Array<{ token: string; platform: string }>,
                     onDelete?: (token: string) => void): PushTokensService => {
    return {
      tokensFor: async () => tokens,
      delete: async ({ token }: { token: string }) => { onDelete?.(token); },
      upsert: async () => {},
    } as unknown as PushTokensService;
  };

  it('no-ops when APNs config is missing', async () => {
    const service = new PushProducerService(configMock({}), tokensMock([]));
    const summary = await service.deliver({ userId: 'u1', title: 't', body: 'b' });
    expect(summary.skippedDisabled).toBe(true);
    expect(summary.delivered).toBe(0);
  });

  it('no-ops when user has no tokens', async () => {
    // Even with config present, empty token list = no-op (no delivery attempted).
    const service = new PushProducerService(
      configMock({
        APNS_TEAM_ID: 'T', APNS_KEY_ID: 'K',
        APNS_KEY_PEM: '-----BEGIN FAKE-----\n-----END FAKE-----\n',
        APNS_BUNDLE_ID: 'com.collabute.mobile',
      }),
      tokensMock([]),
    );
    const summary = await service.deliver({ userId: 'u1', title: 't', body: 'b' });
    // skippedDisabled OR skippedNoTokens — both mean "nothing happened".
    expect(summary.delivered).toBe(0);
    expect(summary.invalidTokensRemoved).toBe(0);
  });

  it('skips when only non-ios tokens are present', async () => {
    const service = new PushProducerService(
      configMock({
        APNS_TEAM_ID: 'T', APNS_KEY_ID: 'K',
        APNS_KEY_PEM: '-----BEGIN FAKE-----\n-----END FAKE-----\n',
        APNS_BUNDLE_ID: 'com.collabute.mobile',
      }),
      tokensMock([{ token: 'fcmtok', platform: 'android' }]),
    );
    const summary = await service.deliver({ userId: 'u1', title: 't', body: 'b' });
    expect(summary.delivered).toBe(0);
  });
});
