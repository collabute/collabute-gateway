import {
  assertCaptureMembership,
  persistCaptureConsentAndSession,
} from './meeting-capture.contracts';

const membership = { organizationId: 'org_1', userId: 'user_1' };
const policySnapshot = {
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
