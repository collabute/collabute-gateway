import { ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { BrowserCompanionService } from './browser-companion.service';
import { Permission } from '@/identity/permissions/permissions.constants';
import type { RequestUser } from '@/identity/session/types';

const installation = {
  id: 'browser-installation-1',
  organizationId: 'org-1',
  userId: 'user-1',
  membershipId: 'member-1',
  credentialSha256: 'a'.repeat(64),
  extensionVersion: '0.1.0',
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

  it('does not forward a browser capture after its credential was revoked before the final liveness check', async () => {
    const select = selectResults([installation], [member]);
    const returning = jest.fn(async () => []);
    const update = jest.fn(() => ({
      set: jest.fn(() => ({
        where: jest.fn(() => ({ returning })),
      })),
    }));
    const service = new BrowserCompanionService(
      { db: { select, update } } as never,
      { get: jest.fn((key: string) => (key === 'INTERNAL_SERVICE_KEY' ? 'service-key' : undefined)) } as never,
      { getEffectivePermissions: jest.fn(() => [Permission.MEETING_CAPTURE_USE]) } as never,
    );
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ accepted: true }) });

    await expect(
      service.capture(`cbc_${'a'.repeat(43)}`, {
        meetingUrl: 'https://meet.google.com/abc-defg-hij',
        eventId: '58f381b4-f0f3-4e14-aa1b-d00a7e2bba89',
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(returning).toHaveBeenCalledTimes(1);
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
