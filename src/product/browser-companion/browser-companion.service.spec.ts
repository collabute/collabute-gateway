import {
  ForbiddenException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { BrowserCompanionService } from './browser-companion.service';
import { browserCompanionInstallations, browserCompanionPairings } from '@/database/schema';
import { Permission } from '@/identity/permissions/permissions.constants';
import type { RequestUser } from '@/identity/session/types';

const installation = {
  id: 'browser-installation-1',
  organizationId: 'org-1',
  userId: 'user-1',
  membershipId: 'member-1',
  credentialSha256: 'a'.repeat(64),
  extensionVersion: '0.4.0',
  pairedAt: new Date(),
  lastSeenAt: new Date(),
  revokedAt: null,
  version: 1,
  createdAt: new Date(),
  updatedAt: new Date(),
};

const member = {
  id: 'member-1',
  organizationId: 'org-1',
  userId: 'user-1',
  role: 'member',
  createdAt: new Date(),
};

function requestUser(): RequestUser {
  return {
    id: 'user-1',
    email: 'user@example.com',
    name: 'User',
    image: null,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
    activeOrganizationId: 'org-1',
    membership: member,
    permissions: [Permission.MEETING_CAPTURE_USE],
    session: {
      id: 'session-1',
      userId: 'user-1',
      token: '',
      expiresAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
      ipAddress: null,
      userAgent: null,
      activeOrganizationId: 'org-1',
    },
    slackIdentity: null,
  };
}

function selectResults(...results: unknown[][]) {
  let index = 0;
  return jest.fn(() => ({
    from: jest.fn(() => ({
      where: jest.fn(() => ({
        orderBy: jest.fn(() => ({
          limit: jest.fn(async () => results[index++]),
        })),
        limit: jest.fn(async () => results[index++]),
      })),
    })),
  }));
}

/**
 * A db whose transaction runs createAgentPairing against an in-memory view:
 * `live` is the user's unrevoked installation before the call (if any);
 * `conflict` makes the installation insert lose a race to `winner`.
 */
function agentPairingDb(options: {
  live?: { id: string } | null;
  conflict?: boolean;
  winner?: { id: string } | null;
} = {}) {
  const installationInserts: Record<string, unknown>[] = [];
  const pairingInserts: Record<string, unknown>[] = [];
  const selectWheres: SQL[] = [];
  let selects = 0;
  const tx = {
    select: jest.fn(() => ({
      from: jest.fn(() => ({
        where: jest.fn((where: SQL) => {
          selectWheres.push(where);
          return {
            limit: jest.fn(() => ({
              for: jest.fn(async (mode: string) => {
                expect(mode).toBe('no key update');
                selects += 1;
                if (selects === 1) return options.live ? [options.live] : [];
                return options.winner ? [options.winner] : [];
              }),
            })),
          };
        }),
      })),
    })),
    insert: jest.fn((table: unknown) => ({
      values: jest.fn((values: Record<string, unknown>) => {
        if (table === browserCompanionInstallations) {
          installationInserts.push(values);
          return {
            onConflictDoNothing: jest.fn(() => ({
              returning: jest.fn(async () => (options.conflict ? [] : [{ id: values.id }])),
            })),
          };
        }
        expect(table).toBe(browserCompanionPairings);
        pairingInserts.push(values);
        return Promise.resolve(undefined);
      }),
    })),
    update: jest.fn(() => {
      throw new Error('createAgentPairing must not update anything');
    }),
  };
  const db = {
    transaction: jest.fn((run: (t: typeof tx) => unknown) => {
      selects = 0;
      return run(tx);
    }),
    // Outside the transaction nothing may touch installations.
    insert: jest.fn(() => {
      throw new Error('insert outside the transaction');
    }),
    update: jest.fn(() => {
      throw new Error('update outside the transaction');
    }),
  };
  return { db, tx, installationInserts, pairingInserts, selectWheres };
}

const agentUser = {
  id: 'user-1',
  activeOrganizationId: 'org-1',
  membership: { id: 'member-1' },
} as unknown as RequestUser;

describe('BrowserCompanionService', () => {
  const fetchMock = jest.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    Object.assign(global, { fetch: fetchMock });
  });

  const pairedAccount = {
    email: 'user@example.com',
    name: 'User',
    image: null,
    emailVerified: true,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };

  it('hands a Flow in Chrome pairing code to the extension that asked, once', async () => {
    const store = new Map<string, string>();
    const redis = {
      isAvailable: () => true,
      set: jest.fn(async (key: string, value: string) => {
        store.set(key, value);
      }),
      getDel: jest.fn(async (key: string) => {
        const value = store.get(key) ?? null;
        store.delete(key);
        return value;
      }),
    };
    const service = new BrowserCompanionService(
      { db: agentPairingDb().db } as never,
      { get: jest.fn() } as never,
      { getEffectivePermissions: jest.fn(() => []) } as never,
      redis as never,
    );
    const nonce = 'n'.repeat(43);

    await expect(service.claimAgentPairing(nonce)).resolves.toBeNull();
    const { code } = await service.createAgentPairing(
      { id: 'user-1', activeOrganizationId: 'org-1', membership: { id: 'member-1' } } as unknown as RequestUser,
      nonce,
    );
    await expect(service.claimAgentPairing(nonce)).resolves.toEqual({ code });
    await expect(service.claimAgentPairing(nonce)).resolves.toBeNull();
    await expect(service.claimAgentPairing('short')).resolves.toBeNull();
  });

  it('pairs Flow in Chrome from the desktop without capture consent', async () => {
    const { db, installationInserts, pairingInserts, selectWheres } = agentPairingDb();
    const service = new BrowserCompanionService(
      { db } as never,
      { get: jest.fn() } as never,
      { getEffectivePermissions: jest.fn(() => []) } as never,
    );

    const result = await service.createAgentPairing(agentUser);

    expect(result.code).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(result.installUrl).toBeNull();
    // No live installation yet: a new one waits for the code.
    expect(installationInserts).toEqual([
      expect.objectContaining({ organizationId: 'org-1', userId: 'user-1', membershipId: 'member-1' }),
    ]);
    expect(pairingInserts).toEqual([
      expect.objectContaining({
        installationId: installationInserts[0].id,
        userId: 'user-1',
        codeSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      }),
    ]);
    const { sql, params } = new PgDialect().sqlToQuery(selectWheres[0]);
    expect(sql).toContain('"revoked_at" is null');
    expect(params).toEqual(expect.arrayContaining(['org-1', 'user-1']));
    // No Meet capture consent is forwarded.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('makes the code for the paired installation, which keeps working until the code is exchanged', async () => {
    const { db, tx, installationInserts, pairingInserts } = agentPairingDb({
      live: { id: 'browser-installation-1' },
    });
    const service = new BrowserCompanionService(
      { db } as never,
      { get: jest.fn() } as never,
      { getEffectivePermissions: jest.fn(() => []) } as never,
    );

    await service.createAgentPairing(agentUser);

    // A second unrevoked row would break current_user_uidx (the PROD 500).
    expect(installationInserts).toEqual([]);
    expect(pairingInserts).toEqual([
      expect.objectContaining({ installationId: 'browser-installation-1', organizationId: 'org-1' }),
    ]);
    // Nothing is updated: the paired browser keeps its credential.
    expect(tx.update).not.toHaveBeenCalled();
  });

  it('reuses a pending installation left by an earlier Connect', async () => {
    const { db, installationInserts, pairingInserts } = agentPairingDb({
      live: { id: 'browser-installation-pending' },
    });
    const service = new BrowserCompanionService(
      { db } as never,
      { get: jest.fn() } as never,
      { getEffectivePermissions: jest.fn(() => []) } as never,
    );

    await service.createAgentPairing(agentUser);
    await service.createAgentPairing(agentUser);

    expect(installationInserts).toEqual([]);
    expect(pairingInserts.map((p) => p.installationId)).toEqual([
      'browser-installation-pending',
      'browser-installation-pending',
    ]);
  });

  it('uses the installation a concurrent Connect inserted first', async () => {
    const { db, installationInserts, pairingInserts } = agentPairingDb({
      conflict: true,
      winner: { id: 'browser-installation-raced' },
    });
    const service = new BrowserCompanionService(
      { db } as never,
      { get: jest.fn() } as never,
      { getEffectivePermissions: jest.fn(() => []) } as never,
    );

    await service.createAgentPairing(agentUser);

    expect(installationInserts).toHaveLength(1);
    expect(pairingInserts).toEqual([
      expect.objectContaining({ installationId: 'browser-installation-raced' }),
    ]);
  });

  it('does not forward speaker observations after the credential was revoked before the final liveness check', async () => {
    const select = selectResults([installation], [member], [pairedAccount]);
    const returning = jest.fn(async () => []);
    const update = jest.fn(() => ({
      set: jest.fn(() => ({
        where: jest.fn(() => ({ returning })),
      })),
    }));
    const service = new BrowserCompanionService(
      { db: { select, update } } as never,
      {
        get: jest.fn((key: string) => (key === 'INTERNAL_SERVICE_KEY' ? 'service-key' : undefined)),
      } as never,
      { getEffectivePermissions: jest.fn(() => [Permission.MEETING_CAPTURE_USE]) } as never,
    );
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ accepted: true }) });

    await expect(
      service.speakerObservations(`cbc_${'a'.repeat(43)}`, {
        meetingUrl: 'https://meet.google.com/abc-defg-hij',
        observationSessionId: '748c9a9e-b6c7-4e0c-b50d-a1565420f601',
        detectorVersion: 'meet-v2',
        batchId: '5533f4a5-1a8f-4f4a-a4f1-b643ec701269',
        events: [
          {
            eventId: '58f381b4-f0f3-4e14-aa1b-d00a7e2bba89',
            sequence: 1,
            type: 'MEETING_ENDED',
            observedAt: Date.now(),
          },
        ],
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(returning).toHaveBeenCalledTimes(1);
  });

  it('forwards bounded speaker observations with stable batch idempotency', async () => {
    const select = selectResults([installation], [member], [pairedAccount]);
    const update = jest.fn(() => ({
      set: jest.fn(() => ({
        where: jest.fn(() => ({ returning: jest.fn(async () => [installation]) })),
      })),
    }));
    const service = new BrowserCompanionService(
      { db: { select, update } } as never,
      {
        get: jest.fn((key: string) => {
          if (key === 'INTERNAL_SERVICE_KEY') return 'service-key';
          if (key === 'MEETING_SERVICE_URL') return 'https://meeting.internal';
          return undefined;
        }),
      } as never,
      { getEffectivePermissions: jest.fn(() => [Permission.MEETING_CAPTURE_USE]) } as never,
    );
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ accepted: 1, replayed: 0 }) });

    await service.speakerObservations(`cbc_${'a'.repeat(43)}`, {
      meetingUrl: 'https://meet.google.com/abc-defg-hij',
      captureId: 'capture-1',
      observationSessionId: '748c9a9e-b6c7-4e0c-b50d-a1565420f601',
      detectorVersion: 'meet-v2',
      batchId: '5533f4a5-1a8f-4f4a-a4f1-b643ec701269',
      events: [
        {
          eventId: '58f381b4-f0f3-4e14-aa1b-d00a7e2bba89',
          sequence: 1,
          type: 'ACTIVE_SPEAKER_CHANGED',
          observedAt: Date.now(),
          displayName: 'Alice',
        },
      ],
    });

    expect(fetchMock).toHaveBeenCalledWith(
      new URL('/meeting-capture/browser/speaker-observations', 'https://meeting.internal'),
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          'idempotency-key': `browser-speakers:${installation.id}:5533f4a5-1a8f-4f4a-a4f1-b643ec701269`,
        }),
      }),
    );
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
      meetingUrl: 'https://meet.google.com/abc-defg-hij',
      observationSessionId: '748c9a9e-b6c7-4e0c-b50d-a1565420f601',
      detectorVersion: 'meet-v2',
      captureId: 'capture-1',
    });
  });

  it('rejects speaker observations from a pre-attribution extension without disabling capture', async () => {
    const select = selectResults([{ ...installation, extensionVersion: '0.2.9' }]);
    const service = new BrowserCompanionService(
      { db: { select } } as never,
      { get: jest.fn() } as never,
      { getEffectivePermissions: jest.fn(() => [Permission.MEETING_CAPTURE_USE]) } as never,
    );

    await expect(
      service.speakerObservations(`cbc_${'a'.repeat(43)}`, {
        meetingUrl: 'https://meet.google.com/abc-defg-hij',
        observationSessionId: '748c9a9e-b6c7-4e0c-b50d-a1565420f601',
        detectorVersion: 'meet-v2',
        batchId: '5533f4a5-1a8f-4f4a-a4f1-b643ec701269',
        events: [
          {
            eventId: '58f381b4-f0f3-4e14-aa1b-d00a7e2bba89',
            sequence: 1,
            type: 'MEETING_ENDED',
            observedAt: Date.now(),
          },
        ],
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('requires a trusted dashboard session before a replacement pairing can be created', async () => {
    const service = new BrowserCompanionService(
      { db: {} } as never,
      { get: jest.fn() } as never,
      { getEffectivePermissions: jest.fn(() => [Permission.MEETING_CAPTURE_USE]) } as never,
    );

    await expect(service.createPairing(requestUser() as never)).rejects.toMatchObject({
      status: 403,
    });
  });

  it('does not offer a non-Marketplace browser companion install flow', async () => {
    const service = new BrowserCompanionService(
      { db: {} } as never,
      {
        get: jest.fn((key: string) => {
          if (key === 'BROWSER_COMPANION_INSTALL_URL') {
            return 'https://github.com/collabute/collabute-browser-companion/releases/latest';
          }
          if (key === 'BROWSER_COMPANION_EXTENSION_ID') return 'a'.repeat(32);
          return undefined;
        }),
      } as never,
      { getEffectivePermissions: jest.fn(() => [Permission.MEETING_CAPTURE_USE]) } as never,
    );
    const user = requestUser();
    user.captureSession = {
      surface: 'WEB',
      clientSessionId: 'capture-session-1',
      installationIdSha256: null,
      membershipId: 'member-1',
      version: 1,
      expiresAt: new Date(Date.now() + 60_000),
    };

    await expect(service.createPairing(user as never)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('does not advertise a non-Marketplace install URL in companion status', async () => {
    const select = selectResults([]);
    const service = new BrowserCompanionService(
      { db: { select } } as never,
      {
        get: jest.fn((key: string) => {
          if (key === 'BROWSER_COMPANION_INSTALL_URL') {
            return 'https://github.com/collabute/collabute-browser-companion/releases/latest';
          }
          if (key === 'BROWSER_COMPANION_EXTENSION_ID') return 'a'.repeat(32);
          return undefined;
        }),
      } as never,
      { getEffectivePermissions: jest.fn(() => [Permission.MEETING_CAPTURE_USE]) } as never,
    );

    await expect(service.getStatus(requestUser() as never)).resolves.toMatchObject({
      installUrl: null,
      extensionId: null,
    });
  });

  it('requires an existing companion to reconnect when its speaker-label disclosure is not current', async () => {
    const disclosure = {
      id: 'browser-speaker-disclosure',
      version: 'privacy-2026-07-browser-speakers',
      sha256: 'b'.repeat(64),
    };
    const select = selectResults([installation], [disclosure], []);
    const service = new BrowserCompanionService(
      { db: { select } } as never,
      {
        get: jest.fn((key: string) => {
          if (key === 'BROWSER_COMPANION_INSTALL_URL') {
            return 'https://chromewebstore.google.com/detail/collabute-browser-companion/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
          }
          if (key === 'BROWSER_COMPANION_EXTENSION_ID') return 'a'.repeat(32);
          return undefined;
        }),
      } as never,
      { getEffectivePermissions: jest.fn(() => [Permission.MEETING_CAPTURE_USE]) } as never,
    );

    await expect(service.getStatus(requestUser() as never)).resolves.toMatchObject({
      connected: true,
      speakerAttributionEnabled: false,
      requiresReconnect: true,
    });
  });

  it('requires an extension update even when an old companion accepted the current disclosure', async () => {
    const disclosure = {
      id: 'browser-speaker-disclosure',
      version: 'privacy-2026-07-browser-speakers',
      sha256: 'b'.repeat(64),
    };
    const receipt = {
      disclosureVersion: disclosure.version,
      disclosureSha256: disclosure.sha256,
      acceptedAt: new Date(),
    };
    const select = selectResults(
      [{ ...installation, extensionVersion: '0.3.1' }],
      [disclosure],
      [receipt],
    );
    const service = new BrowserCompanionService(
      { db: { select } } as never,
      {
        get: jest.fn((key: string) => {
          if (key === 'BROWSER_COMPANION_INSTALL_URL') {
            return 'https://chromewebstore.google.com/detail/collabute-browser-companion/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
          }
          if (key === 'BROWSER_COMPANION_EXTENSION_ID') return 'a'.repeat(32);
          return undefined;
        }),
      } as never,
      { getEffectivePermissions: jest.fn(() => [Permission.MEETING_CAPTURE_USE]) } as never,
    );

    await expect(service.getStatus(requestUser() as never)).resolves.toMatchObject({
      connected: true,
      speakerAttributionEnabled: false,
      requiresReconnect: false,
      requiresExtensionUpdate: true,
    });
  });

  it('reports speaker attribution ready for a capable extension with an exact receipt', async () => {
    const disclosure = {
      id: 'browser-speaker-disclosure',
      version: 'privacy-2026-07-browser-speakers',
      sha256: 'b'.repeat(64),
    };
    const receipt = {
      disclosureVersion: disclosure.version,
      disclosureSha256: disclosure.sha256,
      acceptedAt: new Date(),
    };
    const select = selectResults(
      [{ ...installation, extensionVersion: '0.4.0' }],
      [disclosure],
      [receipt],
    );
    const service = new BrowserCompanionService(
      { db: { select } } as never,
      {
        get: jest.fn((key: string) => {
          if (key === 'BROWSER_COMPANION_INSTALL_URL') {
            return 'https://chromewebstore.google.com/detail/collabute-browser-companion/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
          }
          if (key === 'BROWSER_COMPANION_EXTENSION_ID') return 'a'.repeat(32);
          return undefined;
        }),
      } as never,
      { getEffectivePermissions: jest.fn(() => [Permission.MEETING_CAPTURE_USE]) } as never,
    );

    await expect(service.getStatus(requestUser() as never)).resolves.toMatchObject({
      connected: true,
      speakerAttributionEnabled: true,
      requiresReconnect: false,
      requiresExtensionUpdate: false,
    });
  });

  it('supersedes the previously active companion before issuing a replacement pairing', async () => {
    const callOrder: string[] = [];
    const tx = {
      update: jest.fn(() => ({
        set: jest.fn(() => ({
          where: jest.fn(async () => callOrder.push('revoke-current')),
        })),
      })),
      insert: jest.fn(() => ({
        values: jest.fn(() => ({
          returning: jest.fn(async () => {
            callOrder.push('create-replacement');
            return [installation];
          }),
        })),
      })),
    };
    const db = {
      transaction: jest.fn((callback: (transaction: typeof tx) => unknown) => callback(tx)),
      insert: jest.fn(() => ({ values: jest.fn(async () => undefined) })),
    };
    const service = new BrowserCompanionService(
      { db } as never,
      {
        get: jest.fn((key: string) => {
          if (key === 'INTERNAL_SERVICE_KEY') return 'service-key';
          if (key === 'BROWSER_COMPANION_INSTALL_URL') {
            return 'https://chromewebstore.google.com/detail/collabute-browser-companion/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
          }
          if (key === 'BROWSER_COMPANION_EXTENSION_ID') return 'a'.repeat(32);
          return undefined;
        }),
      } as never,
      { getEffectivePermissions: jest.fn(() => [Permission.MEETING_CAPTURE_USE]) } as never,
    );
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({}) });
    const user = requestUser();
    user.captureSession = {
      surface: 'WEB',
      clientSessionId: 'capture-session-1',
      installationIdSha256: null,
      membershipId: 'member-1',
      version: 1,
      expiresAt: new Date(Date.now() + 60_000),
    };

    await service.createPairing(user as never);

    expect(callOrder).toEqual(['revoke-current', 'create-replacement']);
    expect(db.transaction).toHaveBeenCalledTimes(1);
  });

  it('replaces the other companions only once the new pairing code is exchanged', async () => {
    const pairing = {
      id: 'pairing-1',
      installationId: 'browser-installation-2',
      organizationId: 'org-1',
      userId: 'user-1',
      consumedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
    };
    const paired = { ...installation, id: 'browser-installation-2' };
    const updates: { set: Record<string, unknown>; where: unknown }[] = [];
    // The code's installation is still pending (no credential yet).
    const reads = [[pairing], [{ ...paired, credentialSha256: null, pairedAt: null }]];
    const tx = {
      select: jest.fn(() => ({
        from: jest.fn(() => ({
          where: jest.fn(() => ({
            limit: jest.fn(() => ({ for: jest.fn(async () => reads.shift()) })),
          })),
        })),
      })),
      insert: jest.fn(() => {
        throw new Error('a pending installation is paired in place');
      }),
      update: jest.fn(() => ({
        set: jest.fn((set: Record<string, unknown>) => ({
          where: jest.fn((where: unknown) => {
            updates.push({ set, where });
            const done = Promise.resolve(undefined);
            return Object.assign(done, {
              returning: jest.fn(async () =>
                updates.length === 1 ? [{ id: pairing.id }] : [paired],
              ),
            });
          }),
        })),
      })),
    };
    const service = new BrowserCompanionService(
      {
        db: { transaction: jest.fn((run: (t: typeof tx) => unknown) => run(tx)) },
      } as never,
      { get: jest.fn() } as never,
      { getEffectivePermissions: jest.fn(() => []) } as never,
    );

    const result = await service.exchangePairing({ code: 'code', extensionVersion: '0.5.7' });

    expect(result.installationId).toBe('browser-installation-2');
    expect(result.credential).toMatch(/^cbc_/);
    // consume pairing, pair installation, then revoke the others.
    expect(updates).toHaveLength(3);
    // The pending installation gets the credential in place.
    expect(updates[1].set).toMatchObject({
      credentialSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      pairedAt: expect.any(Date),
    });
    const pairedWhere = new PgDialect().sqlToQuery(updates[1].where as SQL);
    expect(pairedWhere.params).toEqual(expect.arrayContaining(['browser-installation-2']));
    const revoke = updates[2];
    expect(revoke.set).toMatchObject({ credentialSha256: null, revokedAt: expect.any(Date) });
    const { sql, params } = new PgDialect().sqlToQuery(revoke.where as SQL);
    expect(sql).toContain('"revoked_at" is null');
    expect(sql).toMatch(/"id" <> \$\d/);
    expect(params).toEqual(
      expect.arrayContaining(['org-1', 'user-1', 'browser-installation-2']),
    );
  });

  it('moves a browser paired from a code for an already-paired installation to a fresh one', async () => {
    const pairing = {
      id: 'pairing-1',
      installationId: 'browser-installation-1',
      organizationId: 'org-1',
      userId: 'user-1',
      consumedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
    };
    const reads = [[pairing], [installation]];
    const updates: { set: Record<string, unknown>; where: SQL }[] = [];
    const inserts: Record<string, unknown>[] = [];
    const order: string[] = [];
    const tx = {
      select: jest.fn(() => ({
        from: jest.fn(() => ({
          where: jest.fn(() => ({
            limit: jest.fn(() => ({ for: jest.fn(async () => reads.shift()) })),
          })),
        })),
      })),
      insert: jest.fn((table: unknown) => ({
        values: jest.fn(async (values: Record<string, unknown>) => {
          expect(table).toBe(browserCompanionInstallations);
          inserts.push(values);
          order.push('insert');
        }),
      })),
      update: jest.fn(() => ({
        set: jest.fn((set: Record<string, unknown>) => ({
          where: jest.fn((where: SQL) => {
            updates.push({ set, where });
            order.push(set.revokedAt ? 'revoke' : 'update');
            const done = Promise.resolve(undefined);
            return Object.assign(done, {
              returning: jest.fn(async () =>
                updates.length === 1
                  ? [{ id: pairing.id }]
                  : [{ ...installation, id: inserts[0]?.id, credentialSha256: set.credentialSha256 }],
              ),
            });
          }),
        })),
      })),
    };
    const service = new BrowserCompanionService(
      { db: { transaction: jest.fn((run: (t: typeof tx) => unknown) => run(tx)) } } as never,
      { get: jest.fn() } as never,
      { getEffectivePermissions: jest.fn(() => []) } as never,
    );

    const result = await service.exchangePairing({ code: 'code', extensionVersion: '0.5.7' });

    // consume pairing, revoke the old installation, then insert the new one
    // (one live row per user), pair it, revoke the rest.
    expect(order).toEqual(['update', 'revoke', 'insert', 'update', 'revoke']);
    expect(updates).toHaveLength(4);
    expect(updates[1].set).toMatchObject({ revokedAt: expect.any(Date), credentialSha256: null });
    expect(new PgDialect().sqlToQuery(updates[1].where).params).toEqual(['browser-installation-1']);
    expect(inserts).toEqual([
      expect.objectContaining({ organizationId: 'org-1', userId: 'user-1', membershipId: 'member-1' }),
    ]);
    expect(inserts[0].id).not.toBe('browser-installation-1');
    expect(updates[2].set).toMatchObject({ credentialSha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(new PgDialect().sqlToQuery(updates[2].where).params).toEqual(
      expect.arrayContaining([inserts[0].id]),
    );
    expect(result.installationId).toBe(inserts[0].id);
  });

  it('reports the paired companion even while a newer pairing waits for its code', async () => {
    const where = jest.fn((_condition: unknown) => ({
      orderBy: jest.fn(() => ({ limit: jest.fn(async () => [installation]) })),
      limit: jest.fn(async () => []),
    }));
    const select = jest.fn(() => ({ from: jest.fn(() => ({ where })) }));
    const service = new BrowserCompanionService(
      { db: { select } } as never,
      { get: jest.fn() } as never,
      { getEffectivePermissions: jest.fn(() => []) } as never,
    );

    await expect(service.getStatus(requestUser() as never)).resolves.toMatchObject({
      connected: true,
      installationId: installation.id,
    });
    const { sql } = new PgDialect().sqlToQuery(where.mock.calls[0][0] as SQL);
    expect(sql).toContain('"credential_sha256" is not null');
  });
});
