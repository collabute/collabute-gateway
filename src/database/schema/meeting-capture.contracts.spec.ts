import {
  assertCaptureCommandLease,
  assertCaptureCommandPayloadHasNoSecrets,
  assertCaptureCommandTarget,
  assertCaptureMembership,
  captureCommandFingerprint,
  captureCommandErrorMessage,
  completeCaptureCommand,
  nextCaptureCommandLease,
  nextCapturePolicyVersion,
  persistCaptureConsentAndSession,
  requeueDeadLetteredCaptureCommand,
  resolveCaptureCommandReplay,
  reserveCaptureCommandActor,
  reserveCaptureCommandInTransaction,
  retryCaptureCommand,
} from './meeting-capture.contracts';

const membership = { organizationId: 'org_1', userId: 'user_1' };
const policySnapshot = {
  scope: 'USER' as const,
  version: 1,
  mode: 'ASK_EACH' as const,
  provider: 'recall',
  botDisplayName: 'Collabute Notetaker',
  captureVideo: false,
  retentionHours: 168,
  joinLeadSeconds: 0,
  consentVersion: 'v1',
};
const consentSnapshot = {
  action: 'GRANTED' as const,
  disclosureVersion: 'v1',
  disclosureSha256: 'a'.repeat(64),
  occurredAt: '2026-07-10T10:00:00.000Z',
};

describe('meeting capture persistence contracts', () => {
  it('rejects secrets from durable command payloads', () => {
    expect(() =>
      assertCaptureCommandPayloadHasNoSecrets({ nested: { leaseToken: 'must-not-persist' } }),
    ).toThrow('payload.nested cannot contain capture credentials');
    expect(() =>
      assertCaptureCommandPayloadHasNoSecrets({
        meetingUrl: 'https://meet.google.com/abc-defg-hij',
      }),
    ).not.toThrow();
  });

  it('rejects actors and creators outside the target organization', () => {
    expect(() =>
      assertCaptureMembership(
        membership,
        { organizationId: 'org_other', userId: 'user_1' },
        'actor',
      ),
    ).toThrow('actor must be a member');
    expect(() => assertCaptureMembership(membership, null, 'creator')).toThrow(
      'creator must be a member',
    );
  });

  it('writes ASK_EACH receipt and immutable session snapshots in one transaction', async () => {
    const tx = { id: 'tx_1' };
    const db = {
      transaction: jest.fn(async (callback: (value: typeof tx) => Promise<string>) => callback(tx)),
    };
    const createConsentReceipt = jest.fn(async () => ({
      id: 'receipt_1',
      action: 'GRANTED' as const,
      disclosureVersion: consentSnapshot.disclosureVersion,
      disclosureSha256: consentSnapshot.disclosureSha256,
    }));
    const createSession = jest.fn(async () => 'session_1');

    await expect(
      persistCaptureConsentAndSession({
        db,
        organizationId: membership.organizationId,
        actorUserId: membership.userId,
        actorMembership: membership,
        creatorUserId: membership.userId,
        creatorMembership: membership,
        policySnapshot,
        consentSnapshot,
        createConsentReceipt,
        createSession,
      }),
    ).resolves.toBe('session_1');

    expect(createConsentReceipt).toHaveBeenCalledWith(tx, consentSnapshot);
    expect(createSession).toHaveBeenCalledWith(tx, {
      policySnapshot,
      consentSnapshot,
      consentReceipt: {
        id: 'receipt_1',
        action: 'GRANTED',
        disclosureVersion: consentSnapshot.disclosureVersion,
        disclosureSha256: consentSnapshot.disclosureSha256,
      },
    });
  });

  it('fails before opening a transaction when ASK_EACH disclosure is absent', async () => {
    const db = { transaction: jest.fn() };

    await expect(
      persistCaptureConsentAndSession({
        db,
        organizationId: membership.organizationId,
        actorUserId: membership.userId,
        actorMembership: membership,
        creatorUserId: membership.userId,
        creatorMembership: membership,
        policySnapshot,
        createSession: jest.fn(),
      }),
    ).rejects.toThrow('ASK_EACH capture requires');
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it('propagates session failures so the database transaction rolls back the receipt', async () => {
    const tx = { id: 'tx_rollback' };
    const rollback = new Error('session insert failed');
    const db = {
      transaction: jest.fn(async (callback: (value: typeof tx) => Promise<string>) => callback(tx)),
    };

    await expect(
      persistCaptureConsentAndSession({
        db,
        organizationId: membership.organizationId,
        actorUserId: membership.userId,
        actorMembership: membership,
        creatorUserId: membership.userId,
        creatorMembership: membership,
        policySnapshot,
        consentSnapshot,
        createConsentReceipt: jest.fn(async () => ({
          id: 'receipt_1',
          action: 'GRANTED' as const,
          disclosureVersion: consentSnapshot.disclosureVersion,
          disclosureSha256: consentSnapshot.disclosureSha256,
        })),
        createSession: jest.fn(async () => {
          throw rollback;
        }),
      }),
    ).rejects.toBe(rollback);
  });

  it('rejects revoked or fabricated consent before opening a transaction', async () => {
    const db = { transaction: jest.fn() };
    const base = {
      db,
      organizationId: membership.organizationId,
      actorUserId: membership.userId,
      actorMembership: membership,
      creatorUserId: membership.userId,
      creatorMembership: membership,
      policySnapshot,
      createConsentReceipt: jest.fn(),
      createSession: jest.fn(),
    };

    await expect(
      persistCaptureConsentAndSession({
        ...base,
        consentSnapshot: {
          ...consentSnapshot,
          action: 'REVOKED',
        } as unknown as typeof consentSnapshot,
      }),
    ).rejects.toThrow('must be GRANTED');
    await expect(
      persistCaptureConsentAndSession({
        ...base,
        consentSnapshot: { ...consentSnapshot, disclosureSha256: 'fabricated' },
      }),
    ).rejects.toThrow('lowercase SHA-256');
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it('rejects a receipt whose normalized disclosure differs from the session snapshot', async () => {
    const tx = { id: 'tx_mismatch' };
    const db = {
      transaction: jest.fn(async (callback: (value: typeof tx) => Promise<string>) => callback(tx)),
    };

    await expect(
      persistCaptureConsentAndSession({
        db,
        organizationId: membership.organizationId,
        actorUserId: membership.userId,
        actorMembership: membership,
        creatorUserId: membership.userId,
        creatorMembership: membership,
        policySnapshot,
        consentSnapshot,
        createConsentReceipt: jest.fn(async () => ({
          action: 'GRANTED' as const,
          disclosureVersion: 'v-fabricated',
          disclosureSha256: consentSnapshot.disclosureSha256,
        })),
        createSession: jest.fn(async () => 'session_1'),
      }),
    ).rejects.toThrow('does not match');
  });
});

describe('meeting capture command contracts', () => {
  const fingerprint = 'b'.repeat(64);
  const identity = {
    organizationId: 'org_1',
    idempotencyKey: 'plan:event_1:v2',
    requestFingerprint: fingerprint,
  };

  it('returns an identical replay and rejects fingerprint conflicts', () => {
    const existing = { id: 'command_1', ...identity };
    expect(resolveCaptureCommandReplay(existing, identity)).toBe(existing);
    expect(() =>
      resolveCaptureCommandReplay(existing, {
        ...identity,
        requestFingerprint: 'c'.repeat(64),
      }),
    ).toThrow('conflicts with a different request');
    expect(() =>
      resolveCaptureCommandReplay(null, { ...identity, idempotencyKey: ' short ' }),
    ).toThrow('8..128 trimmed');
  });

  it('canonicalizes payload key order and rejects target/payload mismatches', () => {
    const first = captureCommandFingerprint({
      type: 'PLAN',
      target: { kind: 'MANUAL' },
      payloadVersion: 1,
      payload: { platform: 'ZOOM', meetingUrl: 'https://zoom.us/j/1' },
    });
    const second = captureCommandFingerprint({
      type: 'PLAN',
      target: { kind: 'MANUAL' },
      payloadVersion: 1,
      payload: { meetingUrl: 'https://zoom.us/j/1', platform: 'ZOOM' },
    });
    expect(first).toBe(second);
    expect(() =>
      assertCaptureCommandTarget({
        type: 'CANCEL',
        target: { kind: 'MANUAL' },
        payloadVersion: 1,
        payload: {},
      }),
    ).toThrow('target does not match');
    expect(() =>
      assertCaptureCommandTarget({
        type: 'RECONCILE',
        target: { kind: 'GLOBAL' },
        payloadVersion: 1,
        payload: { vendorBody: 'not allowed' },
      }),
    ).toThrow('outside schema version 1');
    expect(() =>
      assertCaptureCommandTarget({
        type: 'PLAN',
        target: { kind: 'CALENDAR', calendarEventId: 'event_1' },
        payloadVersion: 1,
        payload: { materialChangeVersion: 2_147_483_648 },
      }),
    ).toThrow('Calendar command payload is invalid');
  });

  it.each([
    [{ extra: undefined }, 'plain JSON'],
    [{ extra: new Date() }, 'plain JSON'],
    [{ extra: BigInt(1) }, 'plain JSON'],
    [{ extra: () => true }, 'plain JSON'],
    [{ extra: Number.NaN }, 'non-finite'],
  ])('rejects non-JSON payload value %p', (extra, error) => {
    expect(() =>
      captureCommandFingerprint({
        type: 'PLAN',
        target: { kind: 'MANUAL' },
        payloadVersion: 1,
        payload: {
          meetingUrl: 'https://meet.google.com/abc-defg-hij',
          platform: 'GOOGLE_MEET',
          ...extra,
        },
      }),
    ).toThrow(error);
  });

  it('derives platform from the direct URL and rejects both mismatch directions', () => {
    const base = {
      type: 'PLAN' as const,
      target: { kind: 'MANUAL' as const },
      payloadVersion: 1 as const,
    };
    expect(() =>
      captureCommandFingerprint({
        ...base,
        payload: { meetingUrl: 'https://meet.google.com/abc-defg-hij', platform: 'ZOOM' },
      }),
    ).toThrow('URL/platform');
    expect(() =>
      captureCommandFingerprint({
        ...base,
        payload: { meetingUrl: 'https://zoom.us/j/123456789', platform: 'GOOGLE_MEET' },
      }),
    ).toThrow('URL/platform');
    expect(() =>
      captureCommandFingerprint({
        ...base,
        payload: {
          meetingUrl: 'https://meet.google.com/abc-defg-hij',
          platform: 'GOOGLE_MEET',
          scheduledJoinAt: 'tomorrow',
        },
      }),
    ).toThrow('scheduledJoinAt');
  });

  it('reserves USER snapshots only after membership validation in the same transaction', async () => {
    const tx = { id: 'tx_actor' };
    const membershipSnapshot = {
      membershipId: 'member_1',
      organizationId: 'org_1',
      userId: 'user_1',
    };
    const reserve = jest.fn(async () => 'command_1');
    await expect(
      reserveCaptureCommandInTransaction({
        db: { transaction: async (callback) => callback(tx) },
        origin: 'WEB_USER',
        type: 'PLAN',
        targetKind: 'MANUAL',
        requestedUserId: 'user_1',
        organizationId: 'org_1',
        loadMembership: async () => membershipSnapshot,
        reserve,
      }),
    ).resolves.toBe('command_1');
    expect(reserve).toHaveBeenCalledWith(tx, {
      actorKind: 'USER',
      actorUserIdSnapshot: 'user_1',
      actorMembershipIdSnapshot: 'member_1',
    });
    expect(() =>
      reserveCaptureCommandActor(
        'WEB_USER',
        'PLAN',
        'MANUAL',
        'user_2',
        membershipSnapshot,
        'org_1',
      ),
    ).toThrow('does not match');
    expect(() =>
      reserveCaptureCommandActor(
        'CALENDAR_AUTOMATION',
        'PLAN',
        'CALENDAR',
        'user_1',
        membershipSnapshot,
        'org_1',
      ),
    ).toThrow('cannot carry');
    expect(
      reserveCaptureCommandActor('CALENDAR_AUTOMATION', 'PLAN', 'CALENDAR', null, null, 'org_1'),
    ).toEqual({
      actorKind: 'SYSTEM',
      actorUserIdSnapshot: null,
      actorMembershipIdSnapshot: null,
    });
    expect(() =>
      reserveCaptureCommandActor('SYSTEM_RECONCILER', 'CANCEL', 'SESSION', null, null, 'org_1'),
    ).toThrow('not authorized');
    expect(
      reserveCaptureCommandActor('CALENDAR_AUTOMATION', 'CANCEL', 'CALENDAR', null, null, 'org_1'),
    ).toEqual({
      actorKind: 'SYSTEM',
      actorUserIdSnapshot: null,
      actorMembershipIdSnapshot: null,
    });
    expect(() =>
      reserveCaptureCommandActor('CALENDAR_AUTOMATION', 'CANCEL', 'SESSION', null, null, 'org_1'),
    ).toThrow('not authorized');
    expect(() =>
      reserveCaptureCommandActor('WEB_USER', 'CANCEL', 'CALENDAR', null, null, 'org_1'),
    ).toThrow('not authorized');
    expect(() =>
      reserveCaptureCommandActor(
        'CALENDAR_AUTOMATION',
        'CANCEL',
        'CALENDAR',
        'user_1',
        membershipSnapshot,
        'org_1',
      ),
    ).toThrow('cannot carry');
  });

  it.each([
    [
      'PLAN',
      { kind: 'MANUAL' },
      { meetingUrl: 'https://meet.google.com/abc-defg-hij', platform: 'GOOGLE_MEET' },
    ],
    ['PLAN', { kind: 'CALENDAR', calendarEventId: 'event_1' }, { materialChangeVersion: 1 }],
    ['CANCEL', { kind: 'SESSION', sessionId: 'session_1' }, { reasonCode: 'USER_REQUESTED' }],
    [
      'CANCEL',
      { kind: 'CALENDAR', calendarEventId: 'event_1' },
      { materialChangeVersion: 2, reasonCode: 'SCHEDULE_CHANGED' },
    ],
    ['RETRY', { kind: 'SESSION', sessionId: 'session_1' }, { reasonCode: 'PROVIDER_RETRY' }],
    ['REJOIN', { kind: 'SESSION', sessionId: 'session_1' }, { reasonCode: 'RECOVERY' }],
    ['REJOIN', { kind: 'SESSION', sessionId: 'session_1' }, { reasonCode: 'AUTOMATIC_POLICY' }],
    [
      'DELETE_VENDOR_MEDIA',
      { kind: 'SESSION', sessionId: 'session_1' },
      { reasonCode: 'RETENTION_EXPIRED', artifactTypes: ['TRANSCRIPT'] },
    ],
    ['RECONCILE', { kind: 'GLOBAL' }, { reasonCode: 'STALE_STATE' }],
    ['RECONCILE', { kind: 'SESSION', sessionId: 'session_1' }, { reasonCode: 'STALE_STATE' }],
    [
      'RECONCILE',
      { kind: 'CALENDAR', calendarEventId: 'event_1' },
      { materialChangeVersion: 1, reasonCode: 'SCHEDULE_CHANGED' },
    ],
  ] as const)('accepts the %s target matrix entry', (type, target, payload) => {
    expect(() =>
      assertCaptureCommandTarget({ type, target, payloadVersion: 1, payload }),
    ).not.toThrow();
  });

  it('rejects calendar cancellation target XOR violations and invalid material versions', () => {
    const base = {
      type: 'CANCEL' as const,
      payloadVersion: 1 as const,
      payload: { materialChangeVersion: 2, reasonCode: 'SCHEDULE_CHANGED' },
    };
    expect(() =>
      assertCaptureCommandTarget({
        ...base,
        target: { kind: 'CALENDAR', sessionId: 'session_1', calendarEventId: 'event_1' },
      }),
    ).toThrow('target does not match');
    expect(() => assertCaptureCommandTarget({ ...base, target: { kind: 'CALENDAR' } })).toThrow(
      'target does not match',
    );
    expect(() =>
      assertCaptureCommandTarget({
        ...base,
        target: { kind: 'CALENDAR', calendarEventId: 'event_1' },
        payload: { materialChangeVersion: -1, reasonCode: 'SCHEDULE_CHANGED' },
      }),
    ).toThrow('Calendar command payload is invalid');
    expect(() =>
      assertCaptureCommandTarget({
        ...base,
        target: { kind: 'CALENDAR', calendarEventId: 'event_1' },
        payload: { materialChangeVersion: 2_147_483_648, reasonCode: 'SCHEDULE_CHANGED' },
      }),
    ).toThrow('Calendar command payload is invalid');
    expect(() =>
      assertCaptureCommandTarget({
        ...base,
        target: { kind: 'CALENDAR', calendarEventId: 'event_1' },
        payload: {
          materialChangeVersion: 2,
          reasonCode: 'SCHEDULE_CHANGED',
          meetingUrl: 'https://meet.google.com/abc-defg-hij',
        },
      }),
    ).toThrow('outside schema version 1');
  });

  it('accepts calendar automation and rejects unknown command reason codes', () => {
    expect(() =>
      assertCaptureCommandTarget({
        type: 'REJOIN',
        target: { kind: 'SESSION', sessionId: 'session_1' },
        payloadVersion: 1,
        payload: { reasonCode: 'AUTOMATIC_POLICY' },
      }),
    ).not.toThrow();
    expect(() =>
      assertCaptureCommandTarget({
        type: 'REJOIN',
        target: { kind: 'SESSION', sessionId: 'session_1' },
        payloadVersion: 1,
        payload: { reasonCode: 'NOT_A_REASON' },
      }),
    ).toThrow('reason code is invalid');
  });

  it('leases only due work or exactly-expired processing and fences active leases', () => {
    const now = new Date('2026-07-10T12:00:00.000Z');
    const pending = {
      status: 'PENDING' as const,
      attemptCount: 0,
      maxAttempts: 3,
      leaseGeneration: 0,
      leaseExpiresAt: null,
      nextRunAt: now,
      processedAt: null,
      lastErrorCode: null,
    };
    const leased = nextCaptureCommandLease(
      pending,
      { expectedStatus: 'PENDING', expectedGeneration: 0 },
      now,
      30_000,
    );

    expect(leased).toMatchObject({
      status: 'PROCESSING',
      attemptCount: 1,
      leaseGeneration: 1,
    });
    expect(() =>
      nextCaptureCommandLease(
        leased,
        { expectedStatus: 'PROCESSING', expectedGeneration: 1 },
        new Date('2026-07-10T12:00:29.999Z'),
        30_000,
      ),
    ).toThrow('not leaseable');
    expect(
      nextCaptureCommandLease(
        leased,
        { expectedStatus: 'PROCESSING', expectedGeneration: 1 },
        new Date('2026-07-10T12:00:30.000Z'),
        30_000,
      ).leaseGeneration,
    ).toBe(2);
    expect(() =>
      assertCaptureCommandLease(
        leased,
        { expectedStatus: 'PROCESSING', expectedGeneration: 0 },
        now,
      ),
    ).toThrow('stale');
    expect(() =>
      assertCaptureCommandLease(
        leased,
        { expectedStatus: 'PROCESSING', expectedGeneration: 1 },
        now,
      ),
    ).not.toThrow();
    expect(() =>
      assertCaptureCommandLease(
        leased,
        { expectedStatus: 'PROCESSING', expectedGeneration: 1 },
        new Date('2026-07-10T12:00:30.000Z'),
      ),
    ).toThrow('stale');
    expect(() =>
      nextCaptureCommandLease(
        pending,
        { expectedStatus: 'PENDING', expectedGeneration: 0 },
        now,
        86_400_001,
      ),
    ).toThrow('up to 24 hours');
    expect(() =>
      nextCaptureCommandLease(
        pending,
        { expectedStatus: 'PENDING', expectedGeneration: 0 },
        new Date(Number.NaN),
        30_000,
      ),
    ).toThrow('valid date');
  });

  it('moves processing work to retry or terminal state with generation fencing', () => {
    const now = new Date('2026-07-10T12:00:00.000Z');
    const processing = {
      status: 'PROCESSING' as const,
      attemptCount: 1,
      maxAttempts: 3,
      leaseGeneration: 4,
      leaseExpiresAt: new Date('2026-07-10T12:01:00.000Z'),
      nextRunAt: null,
      processedAt: null,
      lastErrorCode: null,
    };
    const cas = { expectedStatus: 'PROCESSING' as const, expectedGeneration: 4 };
    const retry = retryCaptureCommand(
      processing,
      cas,
      new Date('2026-07-10T12:02:00.000Z'),
      'RECALL_RATE_LIMIT',
      now,
    );
    expect(retry).toMatchObject({
      status: 'RETRY_PENDING',
      leaseExpiresAt: null,
      processedAt: null,
    });
    expect(completeCaptureCommand(processing, cas, 'DEAD_LETTERED', now)).toMatchObject({
      status: 'DEAD_LETTERED',
      processedAt: now,
      leaseExpiresAt: null,
    });
    expect(() =>
      completeCaptureCommand(
        processing,
        { expectedStatus: 'PROCESSING', expectedGeneration: 3 },
        'SUCCEEDED',
        now,
      ),
    ).toThrow('stale');
  });

  it('requeues a processed dead-letter so the worker can lease it again', () => {
    const now = new Date('2026-07-10T12:00:00.000Z');
    const dead = {
      status: 'DEAD_LETTERED' as const,
      attemptCount: 10,
      maxAttempts: 10,
      leaseGeneration: 10,
      leaseExpiresAt: null,
      nextRunAt: null,
      processedAt: now,
      lastErrorCode: 'LEASE_EXHAUSTED',
    };
    expect(requeueDeadLetteredCaptureCommand(dead, now)).toEqual({
      ...dead,
      status: 'PENDING',
      attemptCount: 0,
      nextRunAt: now,
      processedAt: null,
      lastErrorCode: null,
    });
    expect(() =>
      requeueDeadLetteredCaptureCommand({ ...dead, status: 'SUCCEEDED' }, now),
    ).toThrow('dead-lettered');
  });

  it('uses only canned normalized error messages', () => {
    expect(captureCommandErrorMessage('RECALL_RATE_LIMIT')).toBe(
      'Capture provider rate limited the request.',
    );
  });

  it('increments policy versions only for the exact tenant CAS identity', () => {
    const current = { id: 'policy_1', organizationId: 'org_1', version: 3 };
    expect(nextCapturePolicyVersion(current, current).version).toBe(4);
    expect(() =>
      nextCapturePolicyVersion(current, { ...current, organizationId: 'org_2' }),
    ).toThrow('stale');
  });
});
