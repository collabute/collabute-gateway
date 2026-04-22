import { describe, it, expect } from 'bun:test';
import crypto from 'node:crypto';
import { buildNotificationBody, classify, APNsClient } from './apns-client';
import type { APNsPayload } from './apns-client';

describe('buildNotificationBody', () => {
  it('flattens aps alert and merges userInfo', () => {
    const body = buildNotificationBody({
      title: 'Ready',
      body: 'Meeting is processed',
      badge: 2,
      sound: 'default',
      category: 'meeting_ready',
      interruptionLevel: 'time-sensitive',
      threadId: 'meeting:m-1',
      userInfo: { meetingId: 'm-1', count: 3 },
    });
    expect(body).toEqual({
      aps: {
        alert: { title: 'Ready', body: 'Meeting is processed' },
        sound: 'default',
        badge: 2,
        category: 'meeting_ready',
        'interruption-level': 'time-sensitive',
        'thread-id': 'meeting:m-1',
      },
      meetingId: 'm-1',
      count: 3,
    });
  });

  it('never lets userInfo overwrite the aps payload', () => {
    const body = buildNotificationBody({
      title: 'Hi', body: 'There',
      userInfo: { aps: 'should-be-ignored' as unknown as string },
    });
    expect((body as { aps: unknown }).aps).toMatchObject({ alert: { title: 'Hi' } });
  });
});

describe('classify', () => {
  it('classifies 200 as ok', () => {
    expect(classify(200, undefined, '', 'apns-id-1')).toEqual({ kind: 'ok', apnsId: 'apns-id-1' });
  });

  it('classifies Unregistered as invalid-token', () => {
    const r = classify(410, 'Unregistered', '{"reason":"Unregistered"}', undefined);
    expect(r.kind).toBe('invalid-token');
  });

  it('classifies BadDeviceToken as invalid-token', () => {
    const r = classify(400, 'BadDeviceToken', '{"reason":"BadDeviceToken"}', undefined);
    expect(r.kind).toBe('invalid-token');
  });

  it('classifies InvalidProviderToken as config-error', () => {
    const r = classify(403, 'InvalidProviderToken', '{"reason":"InvalidProviderToken"}', undefined);
    expect(r.kind).toBe('config-error');
  });

  it('classifies TooManyRequests as rate-limited', () => {
    const r = classify(429, 'TooManyRequests', '', undefined);
    expect(r.kind).toBe('rate-limited');
  });

  it('classifies plain 429 as rate-limited even without reason', () => {
    const r = classify(429, undefined, '', undefined);
    expect(r.kind).toBe('rate-limited');
  });

  it('classifies 5xx as transient', () => {
    const r = classify(503, 'InternalServerError', '', undefined);
    expect(r.kind).toBe('transient');
  });

  it('classifies unexpected 4xx as unknown', () => {
    const r = classify(418, undefined, 'teapot', undefined);
    expect(r.kind).toBe('unknown');
  });
});

describe('APNsClient JWT', () => {
  function generateEcKeyPairPem(): string {
    const { privateKey } = crypto.generateKeyPairSync('ec', {
      namedCurve: 'prime256v1',
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    return privateKey as string;
  }

  it('produces a 3-segment JWT with ES256 kid/iss claims', () => {
    const pem = generateEcKeyPairPem();
    const client = new APNsClient({
      teamId: 'TEAMID',
      keyId: 'KEYID',
      privateKeyPem: pem,
      bundleId: 'com.collabute.mobile',
      host: 'api.sandbox.push.apple.com',
    });

    const jwt = (client as unknown as { getJwt: () => string }).getJwt();
    const [headerB64, payloadB64, signatureB64] = jwt.split('.');
    expect(headerB64 && payloadB64 && signatureB64).toBeTruthy();

    const header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8'));
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));

    expect(header).toEqual({ alg: 'ES256', kid: 'KEYID', typ: 'JWT' });
    expect(payload.iss).toBe('TEAMID');
    expect(typeof payload.iat).toBe('number');

    const signature = Buffer.from(signatureB64, 'base64url');
    // ES256 raw-signature is always 64 bytes (r||s, 32 each).
    expect(signature.length).toBe(64);
  });

  it('caches and reuses the JWT within the rotation window', () => {
    const pem = generateEcKeyPairPem();
    const client = new APNsClient({
      teamId: 'TEAM',
      keyId: 'KID',
      privateKeyPem: pem,
      bundleId: 'com.collabute.mobile',
      host: 'api.sandbox.push.apple.com',
    });
    const jwt1 = (client as unknown as { getJwt: () => string }).getJwt();
    const jwt2 = (client as unknown as { getJwt: () => string }).getJwt();
    expect(jwt2).toBe(jwt1);
  });
});
