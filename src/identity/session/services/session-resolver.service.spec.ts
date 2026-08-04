import { Test, TestingModule } from '@nestjs/testing';
import { SessionResolverService } from './session-resolver.service';
import { ConfigService } from '@/core/config/config.service';
import { SESSION_VALIDATOR, SESSION_ENRICHER } from '../interfaces/session-validator.interface';
import type { RequestUser, SessionUser } from '../types';

describe('SessionResolverService', () => {
  let resolver: SessionResolverService;
  let validateSession: jest.Mock;
  let enrichUser: jest.Mock;

  const sessionUser: SessionUser = {
    id: 'user-123',
    workosId: 'workos-123',
    email: 'test@example.com',
    name: 'Test User',
    image: null,
  };

  const enrichedUser = {
    id: 'user-123',
    email: 'test@example.com',
    name: 'Test User',
    image: null,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
    session: {
      id: 'session-123',
      userId: 'user-123',
      token: 'token-a',
      expiresAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
      ipAddress: null,
      userAgent: null,
      activeOrganizationId: 'org-123',
    },
    activeOrganizationId: 'org-123',
    membership: {
      id: 'member-123',
      organizationId: 'org-123',
      userId: 'user-123',
      role: 'owner',
      createdAt: new Date(),
    },
  } as RequestUser;

  const createResolver = async (ttlMs: number) => {
    validateSession = jest.fn();
    enrichUser = jest.fn();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SessionResolverService,
        {
          provide: SESSION_VALIDATOR,
          useValue: { validateSession, getVerifiedSessionId: jest.fn() },
        },
        { provide: SESSION_ENRICHER, useValue: { enrichUser } },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) => (key === 'SESSION_CACHE_TTL_MS' ? ttlMs : undefined)),
          },
        },
      ],
    }).compile();

    resolver = module.get(SessionResolverService);
  };

  beforeEach(async () => {
    await createResolver(30_000);
  });

  it('validates and enriches once per token within the TTL', async () => {
    validateSession.mockResolvedValue(sessionUser);
    enrichUser.mockResolvedValue(enrichedUser);

    const first = await resolver.resolveUser('token-a');
    const second = await resolver.resolveUser('token-a');

    expect(first).toBe(enrichedUser);
    expect(second).toBe(enrichedUser);
    expect(validateSession).toHaveBeenCalledTimes(1);
    expect(enrichUser).toHaveBeenCalledTimes(1);
  });

  it('caches per token, not per user', async () => {
    validateSession.mockResolvedValue(sessionUser);
    enrichUser.mockResolvedValue(enrichedUser);

    await resolver.resolveUser('token-a');
    await resolver.resolveUser('token-b');

    expect(validateSession).toHaveBeenCalledTimes(2);
  });

  it('invalidates a cached legacy session after capture provenance is established', async () => {
    validateSession.mockResolvedValue(sessionUser);
    enrichUser.mockResolvedValue(enrichedUser);

    await resolver.resolveUser('token-a');
    await resolver.resolveUser('token-a');
    expect(validateSession).toHaveBeenCalledTimes(1);

    resolver.invalidate('token-a');
    await resolver.resolveUser('token-a');

    expect(validateSession).toHaveBeenCalledTimes(2);
    expect(enrichUser).toHaveBeenCalledTimes(2);
  });

  it('does not cache failed validation', async () => {
    validateSession.mockResolvedValue(null);

    expect(await resolver.resolveUser('bad-token')).toBeNull();
    expect(await resolver.resolveUser('bad-token')).toBeNull();

    expect(validateSession).toHaveBeenCalledTimes(2);
    expect(enrichUser).not.toHaveBeenCalled();
  });

  it('does not cache degraded fallback users (no membership, no org)', async () => {
    validateSession.mockResolvedValue(sessionUser);
    enrichUser.mockResolvedValue({
      ...enrichedUser,
      membership: null,
      activeOrganizationId: null,
    });

    await resolver.resolveUser('token-a');
    await resolver.resolveUser('token-a');

    expect(validateSession).toHaveBeenCalledTimes(2);
  });

  it('reuses the enriched web session context while revalidating capture provenance', async () => {
    const resolveForUser = jest
      .fn()
      .mockResolvedValue({
        surface: 'WEB',
        clientSessionId: 'capture-1',
        installationIdSha256: null,
        membershipId: 'member-123',
        version: 1,
        expiresAt: new Date(Date.now() + 60_000),
      });
    (resolver as unknown as { captureProvenance: unknown }).captureProvenance = {
      resolveForUser,
    };
    validateSession.mockResolvedValue({
      ...sessionUser,
      verifiedSession: {
        sid: 'session-123',
        userId: 'user-123',
        issuedAt: new Date(),
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    enrichUser.mockResolvedValue(enrichedUser);

    const first = await resolver.resolveUser('token-a');
    const second = await resolver.resolveUser('token-a');

    expect(validateSession).toHaveBeenCalledTimes(1);
    expect(enrichUser).toHaveBeenCalledTimes(1);
    expect(resolveForUser).toHaveBeenCalledTimes(2);
    expect(first).not.toBe(second);
    expect(first?.captureSession?.surface).toBe('WEB');
    expect(second?.captureSession?.surface).toBe('WEB');
  });

  it('deduplicates concurrent resolutions of the same token', async () => {
    let resolveValidation!: (value: SessionUser) => void;
    validateSession.mockReturnValue(
      new Promise((resolve) => {
        resolveValidation = resolve;
      }),
    );
    enrichUser.mockResolvedValue(enrichedUser);

    const first = resolver.resolveUser('token-a');
    const second = resolver.resolveUser('token-a');
    resolveValidation(sessionUser);

    const [a, b] = await Promise.all([first, second]);
    expect(a).toBe(enrichedUser);
    expect(b).toBe(enrichedUser);
    expect(validateSession).toHaveBeenCalledTimes(1);
  });

  it('bypasses the cache entirely when TTL is 0', async () => {
    await createResolver(0);
    validateSession.mockResolvedValue(sessionUser);
    enrichUser.mockResolvedValue(enrichedUser);

    await resolver.resolveUser('token-a');
    await resolver.resolveUser('token-a');

    expect(validateSession).toHaveBeenCalledTimes(2);
  });
});
