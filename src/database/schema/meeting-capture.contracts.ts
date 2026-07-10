import { createHash } from 'node:crypto';
import type {
  MeetingCaptureConsentSnapshot,
  MeetingCapturePolicySnapshot,
} from './meeting-capture';

export interface CaptureMembershipIdentity {
  organizationId: string;
  userId: string;
}

export interface CaptureMembershipSnapshot extends CaptureMembershipIdentity {
  membershipId: string;
}

export type CaptureCommandReservationOrigin =
  | 'WEB_USER'
  | 'CALENDAR_AUTOMATION'
  | 'SYSTEM_RECONCILER'
  | 'VENDOR_RETENTION';

export function deriveCaptureCommandActorKind(
  origin: CaptureCommandReservationOrigin,
  type: CaptureCommandType,
  targetKind: CaptureCommandTargetKind,
): 'SYSTEM' | 'USER' {
  if (
    origin === 'WEB_USER' &&
    ((type === 'PLAN' && targetKind === 'MANUAL') ||
      (['CANCEL', 'RETRY', 'REJOIN'].includes(type) && targetKind === 'SESSION'))
  ) {
    return 'USER';
  }
  if (
    (origin === 'CALENDAR_AUTOMATION' &&
      ((type === 'PLAN' && targetKind === 'CALENDAR') ||
        (type === 'CANCEL' && targetKind === 'CALENDAR') ||
        (type === 'RECONCILE' && targetKind === 'CALENDAR'))) ||
    (origin === 'SYSTEM_RECONCILER' && type === 'RECONCILE') ||
    (origin === 'VENDOR_RETENTION' && type === 'DELETE_VENDOR_MEDIA' && targetKind === 'SESSION')
  ) {
    return 'SYSTEM';
  }
  throw new Error('Capture command origin is not authorized for this type and target');
}

export function reserveCaptureCommandActor(
  origin: CaptureCommandReservationOrigin,
  type: CaptureCommandType,
  targetKind: CaptureCommandTargetKind,
  requestedUserId: string | null,
  membership: CaptureMembershipSnapshot | null,
  organizationId: string,
): {
  actorKind: 'SYSTEM' | 'USER';
  actorUserIdSnapshot: string | null;
  actorMembershipIdSnapshot: string | null;
} {
  const actorKind = deriveCaptureCommandActorKind(origin, type, targetKind);
  if (actorKind === 'SYSTEM') {
    if (requestedUserId || membership) throw new Error('SYSTEM actor cannot carry user snapshots');
    return { actorKind, actorUserIdSnapshot: null, actorMembershipIdSnapshot: null };
  }
  if (
    !requestedUserId ||
    !membership ||
    membership.userId !== requestedUserId ||
    membership.organizationId !== organizationId
  ) {
    throw new Error('USER actor membership does not match the command tenant');
  }
  return {
    actorKind,
    actorUserIdSnapshot: requestedUserId,
    actorMembershipIdSnapshot: membership.membershipId,
  };
}

export async function reserveCaptureCommandInTransaction<TTransaction, TResult>(input: {
  db: { transaction(callback: (tx: TTransaction) => Promise<TResult>): Promise<TResult> };
  origin: CaptureCommandReservationOrigin;
  type: CaptureCommandType;
  targetKind: CaptureCommandTargetKind;
  requestedUserId: string | null;
  organizationId: string;
  loadMembership: (tx: TTransaction) => Promise<CaptureMembershipSnapshot | null>;
  reserve: (
    tx: TTransaction,
    actor: ReturnType<typeof reserveCaptureCommandActor>,
  ) => Promise<TResult>;
}): Promise<TResult> {
  return input.db.transaction(async (tx) => {
    const actorKind = deriveCaptureCommandActorKind(input.origin, input.type, input.targetKind);
    const membership = actorKind === 'USER' ? await input.loadMembership(tx) : null;
    const actor = reserveCaptureCommandActor(
      input.origin,
      input.type,
      input.targetKind,
      input.requestedUserId,
      membership,
      input.organizationId,
    );
    return input.reserve(tx, actor);
  });
}

export interface GrantedConsentReceiptContract {
  action: 'GRANTED';
  disclosureVersion: string;
  disclosureSha256: string;
}

export interface CaptureCommandIdentity {
  organizationId: string;
  idempotencyKey: string;
  requestFingerprint: string;
}

export type CaptureCommandType =
  | 'PLAN'
  | 'CANCEL'
  | 'RETRY'
  | 'REJOIN'
  | 'RECONCILE'
  | 'DELETE_VENDOR_MEDIA';
export type CaptureCommandStatus =
  | 'PENDING'
  | 'RETRY_PENDING'
  | 'PROCESSING'
  | 'SUCCEEDED'
  | 'DEAD_LETTERED'
  | 'CANCELLED';
export type CaptureCommandTargetKind = 'MANUAL' | 'CALENDAR' | 'SESSION' | 'GLOBAL';

export interface CaptureCommandTarget {
  kind: CaptureCommandTargetKind;
  sessionId?: string;
  calendarEventId?: string;
}

export interface CaptureCommandFingerprintInput {
  type: CaptureCommandType;
  target: CaptureCommandTarget;
  payloadVersion: 1;
  payload: Record<string, unknown>;
}

const PAYLOAD_KEYS: Record<string, readonly string[]> = {
  'PLAN:MANUAL': ['meetingUrl', 'platform', 'scheduledJoinAt'],
  'PLAN:CALENDAR': ['materialChangeVersion'],
  'CANCEL:CALENDAR': ['materialChangeVersion', 'reasonCode'],
  'CANCEL:SESSION': ['reasonCode'],
  'RETRY:SESSION': ['reasonCode'],
  'REJOIN:SESSION': ['reasonCode'],
  'DELETE_VENDOR_MEDIA:SESSION': ['artifactTypes', 'reasonCode'],
  'RECONCILE:SESSION': ['reasonCode'],
  'RECONCILE:CALENDAR': ['materialChangeVersion', 'reasonCode'],
  'RECONCILE:GLOBAL': ['reasonCode'],
};

const REASON_CODES = new Set([
  'USER_REQUESTED',
  'SCHEDULE_CHANGED',
  'PROVIDER_RETRY',
  'STALE_STATE',
  'RECOVERY',
  'RETENTION_EXPIRED',
]);
const ARTIFACT_TYPES = new Set(['TRANSCRIPT', 'AUDIO_MIXED', 'VIDEO_MIXED', 'PARTICIPANT_EVENTS']);

function assertPlainJson(value: unknown, path = 'payload'): void {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`${path} contains a non-finite number`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) => assertPlainJson(entry, `${path}[${index}]`));
    return;
  }
  if (typeof value !== 'object') throw new Error(`${path} is not plain JSON`);
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new Error(`${path} is not plain JSON`);
  }
  Object.entries(value as Record<string, unknown>).forEach(([key, entry]) =>
    assertPlainJson(entry, `${path}.${key}`),
  );
}

export function assertCaptureCommandTarget(input: CaptureCommandFingerprintInput): void {
  const { type, target, payload } = input;
  assertPlainJson(payload);
  if (input.payloadVersion !== 1) throw new Error('Unsupported capture command payload version');
  const sessionOnly = ['RETRY', 'REJOIN', 'DELETE_VENDOR_MEDIA'].includes(type);
  const validTarget =
    (type === 'PLAN' &&
      ((target.kind === 'MANUAL' && !target.sessionId && !target.calendarEventId) ||
        (target.kind === 'CALENDAR' && !target.sessionId && Boolean(target.calendarEventId)))) ||
    (sessionOnly &&
      target.kind === 'SESSION' &&
      Boolean(target.sessionId) &&
      !target.calendarEventId) ||
    (type === 'CANCEL' &&
      ((target.kind === 'SESSION' && Boolean(target.sessionId) && !target.calendarEventId) ||
        (target.kind === 'CALENDAR' && !target.sessionId && Boolean(target.calendarEventId)))) ||
    (type === 'RECONCILE' &&
      ((target.kind === 'GLOBAL' && !target.sessionId && !target.calendarEventId) ||
        (target.kind === 'SESSION' && Boolean(target.sessionId) && !target.calendarEventId) ||
        (target.kind === 'CALENDAR' && !target.sessionId && Boolean(target.calendarEventId))));
  if (!validTarget) throw new Error('Capture command target does not match its type');

  const allowed = PAYLOAD_KEYS[`${type}:${target.kind}`];
  if (!allowed || Object.keys(payload).some((key) => !allowed.includes(key))) {
    throw new Error('Capture command payload contains fields outside schema version 1');
  }
  if (
    type === 'PLAN' &&
    target.kind === 'MANUAL' &&
    (typeof payload.meetingUrl !== 'string' || typeof payload.platform !== 'string')
  ) {
    throw new Error('Manual PLAN payload is invalid');
  }
  if (type === 'PLAN' && target.kind === 'MANUAL') {
    const url = new URL(String(payload.meetingUrl));
    const detectedPlatform =
      url.hostname === 'meet.google.com' && /^\/[a-z]{3}-[a-z]{4}-[a-z]{3}\/?$/i.test(url.pathname)
        ? 'GOOGLE_MEET'
        : (url.hostname === 'zoom.us' || url.hostname.endsWith('.zoom.us')) &&
            /^\/(?:j|wc)\/\d+\/?$/.test(url.pathname)
          ? 'ZOOM'
          : null;
    if (
      url.protocol !== 'https:' ||
      !detectedPlatform ||
      url.username ||
      url.password ||
      url.hash ||
      url.toString() !== payload.meetingUrl ||
      payload.platform !== detectedPlatform
    ) {
      throw new Error('Manual PLAN meeting URL/platform is invalid');
    }
    if (
      payload.scheduledJoinAt !== undefined &&
      (typeof payload.scheduledJoinAt !== 'string' ||
        !Number.isFinite(Date.parse(payload.scheduledJoinAt)) ||
        new Date(payload.scheduledJoinAt).toISOString() !== payload.scheduledJoinAt)
    ) {
      throw new Error('Manual PLAN scheduledJoinAt is invalid');
    }
  }
  if (
    target.kind === 'CALENDAR' &&
    (!Number.isInteger(payload.materialChangeVersion) ||
      Number(payload.materialChangeVersion) < 0 ||
      Number(payload.materialChangeVersion) > 2_147_483_647)
  ) {
    throw new Error('Calendar command payload is invalid');
  }
  if (type !== 'PLAN') {
    if (typeof payload.reasonCode !== 'string' || !REASON_CODES.has(payload.reasonCode)) {
      throw new Error('Capture command reason code is invalid');
    }
  }
  if (type === 'DELETE_VENDOR_MEDIA') {
    if (
      !Array.isArray(payload.artifactTypes) ||
      payload.artifactTypes.length === 0 ||
      payload.artifactTypes.some(
        (artifact) => typeof artifact !== 'string' || !ARTIFACT_TYPES.has(artifact),
      )
    ) {
      throw new Error('Vendor media artifact types are invalid');
    }
  }
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, entry]) => [key, canonicalize(entry)]),
    );
  }
  return value;
}

export function captureCommandFingerprint(input: CaptureCommandFingerprintInput): string {
  assertCaptureCommandTarget(input);
  return createHash('sha256')
    .update(JSON.stringify(canonicalize(input)))
    .digest('hex');
}

export function resolveCaptureCommandReplay<TCommand extends CaptureCommandIdentity>(
  existing: TCommand | null | undefined,
  incoming: CaptureCommandIdentity,
): TCommand | null {
  if (
    incoming.idempotencyKey !== incoming.idempotencyKey.trim() ||
    incoming.idempotencyKey.length < 8 ||
    incoming.idempotencyKey.length > 128
  ) {
    throw new Error('Capture command idempotency key must be 8..128 trimmed characters');
  }
  if (!/^[0-9a-f]{64}$/.test(incoming.requestFingerprint)) {
    throw new Error('Capture command fingerprint must be lowercase SHA-256');
  }
  if (!existing) return null;
  if (
    existing.organizationId !== incoming.organizationId ||
    existing.idempotencyKey !== incoming.idempotencyKey
  ) {
    throw new Error('Capture command replay lookup crossed its idempotency boundary');
  }
  if (existing.requestFingerprint !== incoming.requestFingerprint) {
    throw new Error('Capture command idempotency key conflicts with a different request');
  }
  return existing;
}

export interface CaptureCommandLease {
  status: CaptureCommandStatus;
  attemptCount: number;
  maxAttempts: number;
  leaseGeneration: number;
  leaseExpiresAt: Date | null;
  nextRunAt: Date | null;
  processedAt: Date | null;
  lastErrorCode: string | null;
}

export interface CaptureCommandCas {
  expectedStatus: CaptureCommandStatus;
  expectedGeneration: number;
}

function isValidDate(value: Date | null): value is Date {
  return value instanceof Date && Number.isFinite(value.getTime());
}

export const MAX_CAPTURE_COMMAND_LEASE_MS = 24 * 60 * 60 * 1000;

/** Meeting-service stores must use these expected status/generation values in the SQL WHERE and require rowCount=1. */
export function nextCaptureCommandLease(
  command: CaptureCommandLease,
  cas: CaptureCommandCas,
  now: Date,
  leaseDurationMs: number,
): CaptureCommandLease {
  if (!isValidDate(now)) throw new Error('Capture command now must be a valid date');
  if (
    !Number.isSafeInteger(leaseDurationMs) ||
    leaseDurationMs <= 0 ||
    leaseDurationMs > MAX_CAPTURE_COMMAND_LEASE_MS
  ) {
    throw new Error('Capture command lease duration must be a positive integer up to 24 hours');
  }
  if (command.status !== cas.expectedStatus || command.leaseGeneration !== cas.expectedGeneration) {
    throw new Error('Capture command CAS is stale');
  }
  if (command.attemptCount >= command.maxAttempts) {
    throw new Error('Capture command exhausted its attempts');
  }
  const duePending =
    (command.status === 'PENDING' || command.status === 'RETRY_PENDING') &&
    isValidDate(command.nextRunAt) &&
    command.nextRunAt <= now;
  const expiredProcessing =
    command.status === 'PROCESSING' &&
    isValidDate(command.leaseExpiresAt) &&
    command.leaseExpiresAt <= now;
  if (!duePending && !expiredProcessing) throw new Error('Capture command is not leaseable');
  const leaseExpiresAt = new Date(now.getTime() + leaseDurationMs);
  if (!isValidDate(leaseExpiresAt)) throw new Error('Computed capture command expiry is invalid');
  return {
    ...command,
    status: 'PROCESSING',
    attemptCount: command.attemptCount + 1,
    leaseGeneration: command.leaseGeneration + 1,
    leaseExpiresAt,
    nextRunAt: null,
    processedAt: null,
  };
}

export function assertCaptureCommandLease(
  command: CaptureCommandLease,
  cas: CaptureCommandCas,
  now: Date,
): void {
  if (!isValidDate(now)) throw new Error('Capture command now must be a valid date');
  if (
    command.status !== 'PROCESSING' ||
    cas.expectedStatus !== 'PROCESSING' ||
    command.leaseGeneration !== cas.expectedGeneration ||
    !isValidDate(command.leaseExpiresAt) ||
    command.leaseExpiresAt <= now
  ) {
    throw new Error('Capture command lease is stale');
  }
}

export type CaptureCommandErrorCode =
  | 'RECALL_RATE_LIMIT'
  | 'RECALL_UNAVAILABLE'
  | 'RECALL_AUTH'
  | 'INVALID_TARGET'
  | 'LEASE_EXHAUSTED'
  | 'INTERNAL_RETRYABLE'
  | 'INTERNAL_FATAL';

const ERROR_MESSAGES: Record<CaptureCommandErrorCode, string> = {
  RECALL_RATE_LIMIT: 'Capture provider rate limited the request.',
  RECALL_UNAVAILABLE: 'Capture provider is temporarily unavailable.',
  RECALL_AUTH: 'Capture provider authentication failed.',
  INVALID_TARGET: 'Capture command target is invalid.',
  LEASE_EXHAUSTED: 'Capture command exhausted its attempts.',
  INTERNAL_RETRYABLE: 'Capture command failed with a retryable internal error.',
  INTERNAL_FATAL: 'Capture command failed with a terminal internal error.',
};

export function captureCommandErrorMessage(code: CaptureCommandErrorCode): string {
  return ERROR_MESSAGES[code];
}

export function retryCaptureCommand(
  command: CaptureCommandLease,
  cas: CaptureCommandCas,
  nextRunAt: Date,
  errorCode: CaptureCommandErrorCode,
  now: Date,
): CaptureCommandLease {
  assertCaptureCommandLease(command, cas, now);
  if (!isValidDate(nextRunAt)) throw new Error('Retry nextRunAt must be a valid date');
  if (nextRunAt <= now) throw new Error('Retry must be scheduled in the future');
  return {
    ...command,
    status: 'RETRY_PENDING',
    leaseExpiresAt: null,
    nextRunAt,
    processedAt: null,
    lastErrorCode: errorCode,
  };
}

export function completeCaptureCommand(
  command: CaptureCommandLease,
  cas: CaptureCommandCas,
  status: 'SUCCEEDED' | 'DEAD_LETTERED' | 'CANCELLED',
  now: Date,
): CaptureCommandLease {
  assertCaptureCommandLease(command, cas, now);
  return {
    ...command,
    status,
    leaseExpiresAt: null,
    nextRunAt: null,
    processedAt: now,
    lastErrorCode: status === 'DEAD_LETTERED' ? command.lastErrorCode : null,
  };
}

export interface CapturePolicyCasIdentity {
  id: string;
  organizationId: string;
  version: number;
}

export function nextCapturePolicyVersion(
  current: CapturePolicyCasIdentity,
  expected: CapturePolicyCasIdentity,
): CapturePolicyCasIdentity {
  if (
    current.id !== expected.id ||
    current.organizationId !== expected.organizationId ||
    current.version !== expected.version
  ) {
    throw new Error('Capture policy CAS is stale');
  }
  return { ...current, version: current.version + 1 };
}

export function normalizeGrantedConsent(
  snapshot: MeetingCaptureConsentSnapshot,
  policySnapshot: MeetingCapturePolicySnapshot,
): MeetingCaptureConsentSnapshot {
  if (snapshot.action !== 'GRANTED') {
    throw new Error('ASK_EACH consent must be GRANTED');
  }
  if (!snapshot.disclosureVersion.trim()) {
    throw new Error('ASK_EACH consent requires a disclosure version');
  }
  if (!/^[0-9a-f]{64}$/.test(snapshot.disclosureSha256)) {
    throw new Error('ASK_EACH consent requires a lowercase SHA-256 disclosure hash');
  }
  if (!Number.isFinite(Date.parse(snapshot.occurredAt))) {
    throw new Error('ASK_EACH consent requires a valid occurrence timestamp');
  }
  if (
    policySnapshot.consentVersion &&
    policySnapshot.consentVersion !== snapshot.disclosureVersion
  ) {
    throw new Error('ASK_EACH consent disclosure does not match the policy version');
  }
  return { ...snapshot };
}

export function assertCaptureMembership(
  expected: CaptureMembershipIdentity,
  actual: CaptureMembershipIdentity | null | undefined,
  role: 'actor' | 'creator',
): void {
  if (
    !actual ||
    actual.organizationId !== expected.organizationId ||
    actual.userId !== expected.userId
  ) {
    throw new Error(`Meeting capture ${role} must be a member of the target organization`);
  }
}

export interface CaptureConsentTransaction<
  TTransaction,
  TReceipt extends GrantedConsentReceiptContract,
  TSession,
> {
  db: {
    transaction(callback: (tx: TTransaction) => Promise<TSession>): Promise<TSession>;
  };
  organizationId: string;
  actorUserId: string;
  actorMembership: CaptureMembershipIdentity | null | undefined;
  creatorUserId: string;
  creatorMembership: CaptureMembershipIdentity | null | undefined;
  policySnapshot: MeetingCapturePolicySnapshot;
  consentSnapshot?: MeetingCaptureConsentSnapshot;
  createConsentReceipt?: (
    tx: TTransaction,
    consent: MeetingCaptureConsentSnapshot,
  ) => Promise<TReceipt>;
  createSession: (
    tx: TTransaction,
    immutable: {
      policySnapshot: MeetingCapturePolicySnapshot;
      consentSnapshot?: MeetingCaptureConsentSnapshot;
      consentReceipt: TReceipt | null;
    },
  ) => Promise<TSession>;
}

/**
 * Persistence boundary for a capture request. ASK_EACH consent and its session
 * are written in one transaction, and immutable snapshots travel with the
 * session even if the source policy/actor is later changed or anonymized.
 */
export async function persistCaptureConsentAndSession<
  TTransaction,
  TReceipt extends GrantedConsentReceiptContract,
  TSession,
>(input: CaptureConsentTransaction<TTransaction, TReceipt, TSession>): Promise<TSession> {
  assertCaptureMembership(
    { organizationId: input.organizationId, userId: input.actorUserId },
    input.actorMembership,
    'actor',
  );
  assertCaptureMembership(
    { organizationId: input.organizationId, userId: input.creatorUserId },
    input.creatorMembership,
    'creator',
  );

  const normalizedConsent = input.consentSnapshot
    ? normalizeGrantedConsent(input.consentSnapshot, input.policySnapshot)
    : undefined;
  const asksEachTime = input.policySnapshot.mode === 'ASK_EACH';
  if (asksEachTime && (!normalizedConsent || !input.createConsentReceipt)) {
    throw new Error('ASK_EACH capture requires a consent receipt and immutable disclosure');
  }
  if (input.createConsentReceipt && !normalizedConsent) {
    throw new Error('Consent receipts require identical normalized disclosure input');
  }

  return input.db.transaction(async (tx) => {
    const consentReceipt = input.createConsentReceipt
      ? await input.createConsentReceipt(tx, normalizedConsent!)
      : null;
    if (
      consentReceipt &&
      (consentReceipt.action !== 'GRANTED' ||
        consentReceipt.disclosureVersion !== normalizedConsent!.disclosureVersion ||
        consentReceipt.disclosureSha256 !== normalizedConsent!.disclosureSha256)
    ) {
      throw new Error('Consent receipt does not match the normalized granted disclosure');
    }
    return input.createSession(tx, {
      policySnapshot: input.policySnapshot,
      consentSnapshot: normalizedConsent,
      consentReceipt,
    });
  });
}
