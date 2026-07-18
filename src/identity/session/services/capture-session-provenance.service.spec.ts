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
  it('establishes WEB provenance for the selected local membership when WorkOS has another ambient org', async () => {
    const row = provenanceRow();
    const insertValues = jest.fn(() => ({
      onConflictDoNothing: jest.fn().mockResolvedValue(undefined),
    }));
    const rows = [[], [row]];
    const select = jest.fn(() => ({
      from: jest.fn(() => ({
        where: jest.fn(() => ({ limit: jest.fn(async () => rows.shift() ?? []) })),
      })),
    }));
    const service = new CaptureSessionProvenanceService(
      {
        db: {
          insert: jest.fn(() => ({ values: insertValues })),
          select,
        },
      } as never,
      {
        getVerifiedSessionMetadata: jest.fn().mockResolvedValue({
          sid,
          userId: 'workos-user-1',
          organizationId: 'org-ambient-default',
          issuedAt: new Date(Date.now() - 1_000),
          expiresAt: new Date(Date.now() + 60_000),
        }),
        validateSession: jest.fn().mockResolvedValue({ id: 'workos-user-1' }),
      } as never,
      {
        enrichUser: jest.fn().mockResolvedValue({
          id: 'user-1',
          activeOrganizationId: 'org-1',
          membership: {
            id: 'member-1',
            organizationId: 'org-1',
            userId: 'user-1',
            role: 'owner',
            createdAt: new Date(),
          },
        }),
      } as never,
    );

    await expect(
      service.establishFromVerifiedCallback({ accessToken: 'verified-token', surface: 'WEB' }),
    ).resolves.toEqual(
      expect.objectContaining({
        surface: 'WEB',
        clientSessionId: 'capture-client-1',
      }),
    );

    expect(insertValues).toHaveBeenCalledWith(
      expect.objectContaining({
        membershipIdSnapshot: 'member-1',
        userIdSnapshot: 'user-1',
        organizationIdSnapshot: 'org-1',
      }),
    );
  });

  it('renews expired WEB provenance when WorkOS reuses the verified session SID', async () => {
    const expired = provenanceRow({
      expiresAt: new Date(Date.now() - 60_000),
      version: 3,
    });
    const renewedExpiry = new Date(Date.now() + 300_000);
    const renewed = provenanceRow({ expiresAt: renewedExpiry, version: 4 });
    const rows = [[expired], [expired], [renewed]];
    const returning = jest.fn().mockResolvedValue([{ id: expired.id }]);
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
    const insert = jest.fn();
    const service = new CaptureSessionProvenanceService(
      { db: { insert, select, update } } as never,
      {
        getVerifiedSessionMetadata: jest.fn().mockResolvedValue({
          sid,
          userId: 'workos-user-1',
          organizationId: 'org-ambient-default',
          issuedAt: new Date(Date.now() - 1_000),
          expiresAt: renewedExpiry,
        }),
        validateSession: jest.fn().mockResolvedValue({ id: 'workos-user-1' }),
      } as never,
      {
        enrichUser: jest.fn().mockResolvedValue({
          id: 'user-1',
          activeOrganizationId: 'org-1',
          membership: {
            id: 'member-1',
            organizationId: 'org-1',
            userId: 'user-1',
            role: 'owner',
            createdAt: new Date(),
          },
        }),
      } as never,
    );

    await expect(
      service.establishFromVerifiedCallback({ accessToken: 'refreshed-token', surface: 'WEB' }),
    ).resolves.toEqual(
      expect.objectContaining({
        surface: 'WEB',
        clientSessionId: 'capture-client-1',
        version: 4,
        expiresAt: renewedExpiry,
      }),
    );

    expect(insert).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledTimes(1);
    expect(returning).toHaveBeenCalledTimes(1);
  });

  it('re-establishes revoked provenance when WorkOS issues a newer token for the same SID', async () => {
    const revokedAt = new Date(Date.now() - 10_000);
    const revoked = provenanceRow({ revokedAt, version: 4 });
    const nextIssuedAt = new Date(Date.now() - 5_000);
    const nextExpiresAt = new Date(Date.now() + 300_000);
    const reestablished = provenanceRow({
      issuedAt: nextIssuedAt,
      expiresAt: nextExpiresAt,
      revokedAt: null,
      version: 5,
    });
    const rows = [[revoked], [reestablished]];
    const returning = jest.fn().mockResolvedValue([{ id: revoked.id }]);
    const update = jest.fn(() => ({
      set: jest.fn(() => ({
        where: jest.fn(() => ({ returning })),
      })),
    }));
    const service = new CaptureSessionProvenanceService(
      {
        db: {
          insert: jest.fn(),
          select: jest.fn(() => ({
            from: jest.fn(() => ({
              where: jest.fn(() => ({ limit: jest.fn(async () => rows.shift() ?? []) })),
            })),
          })),
          update,
        },
      } as never,
      {
        getVerifiedSessionMetadata: jest.fn().mockResolvedValue({
          sid,
          userId: 'workos-user-1',
          organizationId: 'org-ambient-default',
          issuedAt: nextIssuedAt,
          expiresAt: nextExpiresAt,
        }),
        validateSession: jest.fn().mockResolvedValue({ id: 'workos-user-1' }),
      } as never,
      {
        enrichUser: jest.fn().mockResolvedValue({
          id: 'user-1',
          activeOrganizationId: 'org-1',
          membership: {
            id: 'member-1',
            organizationId: 'org-1',
            userId: 'user-1',
            role: 'owner',
            createdAt: new Date(),
          },
        }),
      } as never,
    );

    await expect(
      service.establishFromVerifiedCallback({ accessToken: 'new-login-token', surface: 'WEB' }),
    ).resolves.toEqual(
      expect.objectContaining({
        surface: 'WEB',
        clientSessionId: 'capture-client-1',
        version: 5,
        expiresAt: nextExpiresAt,
      }),
    );
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('rebinds an expired desktop SID to web after a newer interactive login', async () => {
    const expiredAt = new Date(Date.now() - 10_000);
    const expiredDesktop = provenanceRow({
      surface: 'DESKTOP',
      installationIdSha256: 'a'.repeat(64),
      expiresAt: expiredAt,
      version: 6,
    });
    const nextIssuedAt = new Date(Date.now() - 5_000);
    const nextExpiresAt = new Date(Date.now() + 300_000);
    const webSession = provenanceRow({
      issuedAt: nextIssuedAt,
      expiresAt: nextExpiresAt,
      version: 7,
    });
    const rows = [[expiredDesktop], [webSession]];
    const returning = jest.fn().mockResolvedValue([{ id: expiredDesktop.id }]);
    const update = jest.fn(() => ({
      set: jest.fn(() => ({
        where: jest.fn(() => ({ returning })),
      })),
    }));
    const service = new CaptureSessionProvenanceService(
      {
        db: {
          insert: jest.fn(),
          select: jest.fn(() => ({
            from: jest.fn(() => ({
              where: jest.fn(() => ({ limit: jest.fn(async () => rows.shift() ?? []) })),
            })),
          })),
          update,
        },
      } as never,
      {
        getVerifiedSessionMetadata: jest.fn().mockResolvedValue({
          sid,
          userId: 'workos-user-1',
          organizationId: 'org-ambient-default',
          issuedAt: nextIssuedAt,
          expiresAt: nextExpiresAt,
        }),
        validateSession: jest.fn().mockResolvedValue({ id: 'workos-user-1' }),
      } as never,
      {
        enrichUser: jest.fn().mockResolvedValue({
          id: 'user-1',
          activeOrganizationId: 'org-1',
          membership: {
            id: 'member-1',
            organizationId: 'org-1',
            userId: 'user-1',
            role: 'owner',
            createdAt: new Date(),
          },
        }),
      } as never,
    );

    await expect(
      service.establishFromVerifiedCallback({ accessToken: 'new-web-token', surface: 'WEB' }),
    ).resolves.toEqual(
      expect.objectContaining({
        surface: 'WEB',
        clientSessionId: 'capture-client-1',
        version: 7,
      }),
    );
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('accepts a concurrent same-binding renewal only after reloading the CAS winner', async () => {
    const expired = provenanceRow({
      expiresAt: new Date(Date.now() - 60_000),
      version: 3,
    });
    const renewedExpiry = new Date(Date.now() + 300_000);
    const renewed = provenanceRow({ expiresAt: renewedExpiry, version: 4 });
    const rows = [[expired], [expired], [renewed]];
    const returning = jest.fn().mockResolvedValue([]);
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
      {
        getVerifiedSessionMetadata: jest.fn().mockResolvedValue({
          sid,
          userId: 'workos-user-1',
          organizationId: 'org-ambient-default',
          issuedAt: new Date(Date.now() - 1_000),
          expiresAt: renewedExpiry,
        }),
        validateSession: jest.fn().mockResolvedValue({ id: 'workos-user-1' }),
      } as never,
      {
        enrichUser: jest.fn().mockResolvedValue({
          id: 'user-1',
          activeOrganizationId: 'org-1',
          membership: {
            id: 'member-1',
            organizationId: 'org-1',
            userId: 'user-1',
            role: 'owner',
            createdAt: new Date(),
          },
        }),
      } as never,
    );

    await expect(
      service.establishFromVerifiedCallback({ accessToken: 'refreshed-token', surface: 'WEB' }),
    ).resolves.toEqual(expect.objectContaining({ version: 4, expiresAt: renewedExpiry }));
    expect(update).toHaveBeenCalledTimes(1);
  });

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
