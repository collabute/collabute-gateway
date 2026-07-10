import type {
  MeetingCaptureConsentSnapshot,
  MeetingCapturePolicySnapshot,
} from './meeting-capture';

export interface CaptureMembershipIdentity {
  organizationId: string;
  userId: string;
}

export interface GrantedConsentReceiptContract {
  action: 'GRANTED';
  disclosureVersion: string;
  disclosureSha256: string;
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
