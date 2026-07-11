import { CaptureSessionProvenanceService } from './capture-session-provenance.service';
import { hashCaptureClientSessionSid } from '@/database/schema/meeting-capture.contracts';

const sid = 'verified-workos-session-sid';

function provenanceRow(overrides: Record<string, unknown> = {}) {
  const now = Date.now();
  return {
    id: 'capture-client-1',
    sessionSidSha256: hashCaptureClientSessionSid(sid),
    surface: 'WEB' as const,
    installationIdSha256: null,
    membershipId: 'member-1',
    userId: 'user-1',
    organizationId: 'org-1',
    membershipIdSnapshot: 'member-1',
    userIdSnapshot: 'user-1',
    organizationIdSnapshot: 'org-1',
    issuedAt: new Date(now - 60_000),
    expiresAt: new Date(now + 60_000),
    revokedAt: null,
    version: 1,
    ...overrides,
  };
}

function createService(rows: unknown[][], updates: Array<unknown[] | Error>) {
  const returning = jest.fn(async () => {
    const result = updates.shift() ?? [];
    if (result instanceof Error) throw result;
    return result;
  });
  const update = jest.fn(() => ({
    set: jest.fn(() => ({
      where: jest.fn(() => ({ returning })),
    })),
  }));
  const select = jest.fn(() => ({
    from: jest.fn(() => ({
      where: jest.fn(() => ({ limit: jest.fn(async () => rows.shift() ?? []) })),
    })),
  }));
  const service = new CaptureSessionProvenanceService(
    { db: { select, update } } as never,
    {} as never,
    {} as never,
  );
  return { service, update, returning };
}

describe('CaptureSessionProvenanceService CAS', () => {
  it('retries a lost revoke CAS and confirms exactly one terminal update', async () => {
    const row = provenanceRow();
    const { service, update } = createService([[row], [row]], [[], [{ id: row.id }]]);
    await expect(service.revokeByVerifiedSid(sid)).resolves.toBeUndefined();
    expect(update).toHaveBeenCalledTimes(2);
  });

  it('fails closed when revoke persistence fails', async () => {
    const { service } = createService([[provenanceRow()]], [new Error('database unavailable')]);
    await expect(service.revokeByVerifiedSid(sid)).rejects.toThrow('database unavailable');
  });

  it('treats a previously revoked row as terminal and idempotent', async () => {
    const { service, update } = createService(
      [[provenanceRow({ revokedAt: new Date(), version: 2 })]],
      [],
    );
    await expect(service.revokeByVerifiedSid(sid)).resolves.toBeUndefined();
    expect(update).not.toHaveBeenCalled();
  });

  it('forbids rotating-SID provenance transfer even for the same identity', async () => {
    const { service } = createService([[provenanceRow()]], [[]]);
    await expect(
      service.rotateVerifiedSid({
        currentVerifiedSid: sid,
        nextVerifiedSid: 'verified-workos-session-sid-next',
        nextExpiresAt: new Date(Date.now() + 120_000),
      }),
    ).rejects.toThrow('Cross-SID capture provenance transfer is forbidden');
  });

  it('rejects an unconfirmed stable-SID extension CAS', async () => {
    const { service } = createService([[provenanceRow()]], [[]]);
    await expect(
      service.rotateVerifiedSid({
        currentVerifiedSid: sid,
        nextVerifiedSid: sid,
        nextExpiresAt: new Date(Date.now() + 120_000),
      }),
    ).rejects.toThrow('rotation CAS was not confirmed');
  });

  it('returns false when expected stable provenance vanished before extension', async () => {
    const { service } = createService([[]], []);
    await expect(
      service.rotateVerifiedSid({
        currentVerifiedSid: sid,
        nextVerifiedSid: sid,
        nextExpiresAt: new Date(Date.now() + 120_000),
      }),
    ).resolves.toBe(false);
  });
});
