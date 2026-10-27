import {
  ForbiddenException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { BrowserCompanionService } from './browser-companion.service';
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
    const tx = {
      update: jest.fn(() => ({ set: jest.fn(() => ({ where: jest.fn(async () => undefined) })) })),
      insert: jest.fn(() => ({ values: jest.fn(async () => undefined) })),
    };
    const service = new BrowserCompanionService(
      {
        db: {
          transaction: jest.fn(async (run: (t: typeof tx) => Promise<void>) => run(tx)),
          insert: jest.fn(() => ({ values: jest.fn(async () => undefined) })),
        },
      } as never,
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
    const txUpdateWhere = jest.fn(async () => undefined);
    const txInsertValues = jest.fn(async () => undefined);
    const tx = {
      update: jest.fn(() => ({ set: jest.fn(() => ({ where: txUpdateWhere })) })),
      insert: jest.fn(() => ({ values: txInsertValues })),
    };
    const pairingValues = jest.fn(async () => undefined);
    const service = new BrowserCompanionService(
      {
        db: {
          transaction: jest.fn(async (run: (t: typeof tx) => Promise<void>) => run(tx)),
          insert: jest.fn(() => ({ values: pairingValues })),
        },
      } as never,
      { get: jest.fn() } as never,
      { getEffectivePermissions: jest.fn(() => []) } as never,
    );

    const result = await service.createAgentPairing({
      id: 'user-1',
      activeOrganizationId: 'org-1',
      membership: { id: 'member-1' },
    } as unknown as RequestUser);

    expect(result.code).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(result.installUrl).toBeNull();
    // The old companion is revoked, a fresh installation waits for the code.
    expect(txUpdateWhere).toHaveBeenCalled();
    expect(txInsertValues).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: 'org-1', userId: 'user-1', membershipId: 'member-1' }),
    );
    expect(pairingValues).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user-1', codeSha256: expect.stringMatching(/^[0-9a-f]{64}$/) }),
    );
    // No Meet capture consent is forwarded.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not forward a browser capture after its credential was revoked before the final liveness check', async () => {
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
      service.capture(`cbc_${'a'.repeat(43)}`, {
        meetingUrl: 'https://meet.google.com/abc-defg-hij',
        eventId: '58f381b4-f0f3-4e14-aa1b-d00a7e2bba89',
        signedInEmail: 'user@example.com',
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(returning).toHaveBeenCalledTimes(1);
  });

  it('does not forward a capture when the signed-in Google account is not the paired Collabute account', async () => {
    const select = selectResults([installation], [member], [pairedAccount]);
    const service = new BrowserCompanionService(
      { db: { select, update: jest.fn() } } as never,
      { get: jest.fn() } as never,
      { getEffectivePermissions: jest.fn(() => [Permission.MEETING_CAPTURE_USE]) } as never,
    );

    await expect(
      service.capture(`cbc_${'a'.repeat(43)}`, {
        meetingUrl: 'https://meet.google.com/abc-defg-hij',
        eventId: '58f381b4-f0f3-4e14-aa1b-d00a7e2bba89',
        signedInEmail: 'muperdev@gmail.com',
      }),
    ).rejects.toMatchObject({
      response: {
        code: 'BROWSER_CAPTURE_IDENTITY_MISMATCH',
      },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('forwards a capture only when the signed-in Google account matches the paired account', async () => {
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
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ accepted: true }) });

    await service.capture(`cbc_${'a'.repeat(43)}`, {
      meetingUrl: 'https://meet.google.com/abc-defg-hij',
      eventId: '58f381b4-f0f3-4e14-aa1b-d00a7e2bba89',
      signedInEmail: 'User@example.com',
    });

    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      meetingUrl: 'https://meet.google.com/abc-defg-hij',
      signedInEmail: 'User@example.com',
    });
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
});
