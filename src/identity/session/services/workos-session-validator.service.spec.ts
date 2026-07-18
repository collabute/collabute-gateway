import { Test, TestingModule } from '@nestjs/testing';
import { WorkOSSessionValidatorService } from './workos-session-validator.service';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import { createCipheriv } from 'crypto';
import { generateKeyPair, SignJWT, type KeyLike } from 'jose';

describe('WorkOSSessionValidatorService', () => {
  let service: WorkOSSessionValidatorService;
  let drizzleService: jest.Mocked<DrizzleService>;
  let mockLimit: jest.Mock;

  const mockCookiePassword = 'a'.repeat(32);

  beforeEach(async () => {
    const mockConfigService = {
      get: jest.fn((key: string) => {
        if (key === 'WORKOS_COOKIE_PASSWORD') return mockCookiePassword;
        if (key === 'WORKOS_CLIENT_ID') return 'client-test';
        if (key === 'WORKOS_API_KEY') return 'sk_test';
        if (key === 'WORKOS_JWT_ISSUER') return undefined;
        return '';
      }),
      isDevelopment: false,
    };

    global.fetch = jest
      .fn()
      .mockResolvedValue({ ok: false, status: 404 }) as unknown as typeof fetch;

    mockLimit = jest.fn().mockResolvedValue([]);

    const mockDb = {
      select: jest.fn().mockReturnValue({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            limit: mockLimit,
          }),
        }),
      }),
    };

    const mockDrizzleService = {
      db: mockDb,
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        WorkOSSessionValidatorService,
        {
          provide: ConfigService,
          useValue: mockConfigService,
        },
        {
          provide: DrizzleService,
          useValue: mockDrizzleService,
        },
      ],
    }).compile();

    service = module.get<WorkOSSessionValidatorService>(WorkOSSessionValidatorService);
    drizzleService = module.get(DrizzleService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('should return null for undefined session', async () => {
    const result = await service.validateSession(undefined);
    expect(result).toBeNull();
  });

  it('should return null for empty session', async () => {
    const result = await service.validateSession('');
    expect(result).toBeNull();
  });

  it('should return null for invalid base64 session', async () => {
    const result = await service.validateSession('invalid-base64!!!');
    expect(result).toBeNull();
  });

  it('should return null for expired session', async () => {
    const expiredSession = {
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      userId: 'user-123',
      expiresAt: Date.now() - 1000,
    };

    const sealed = sealSession(expiredSession, mockCookiePassword);
    const result = await service.validateSession(sealed);
    expect(result).toBeNull();
  });

  it('should return basic legacy session info when sealed-cookie user is not in database', async () => {
    const validSession = {
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      userId: 'user-123',
      expiresAt: Date.now() + 10000,
    };

    const sealed = sealSession(validSession, mockCookiePassword);

    mockLimit.mockResolvedValue([]);

    const result = await service.validateSession(sealed);
    expect(result).toEqual({
      id: validSession.userId,
      workosId: validSession.userId,
      email: '',
      name: null,
      image: null,
    });
  });

  it('should return session user for valid session', async () => {
    const validSession = {
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      userId: 'user-123',
      expiresAt: Date.now() + 10000,
    };

    const mockUser = {
      id: 'user-123',
      email: 'test@example.com',
      name: 'Test User',
      image: 'https://example.com/image.jpg',
    };

    const sealed = sealSession(validSession, mockCookiePassword);

    mockLimit.mockResolvedValue([mockUser]);

    const result = await service.validateSession(sealed);

    expect(result).toEqual({
      id: mockUser.id,
      workosId: validSession.userId,
      email: mockUser.email,
      name: mockUser.name,
      image: mockUser.image,
    });
  });

  it('rejects a bearer JWT with a forged signature', async () => {
    const { publicKey: trustedPublicKey } = await generateKeyPair('RS256');
    const { privateKey: attackerPrivateKey } = await generateKeyPair('RS256');
    setJwks(service, trustedPublicKey);

    const token = await signWorkOSToken(attackerPrivateKey, {
      sub: 'user-123',
      org_id: 'org-123',
    });

    const result = await service.validateSession(token);

    expect(result).toBeNull();
    expect(mockLimit).not.toHaveBeenCalled();
  });

  it('rejects an alg=none bearer JWT', async () => {
    const { publicKey } = await generateKeyPair('RS256');
    setJwks(service, publicKey);

    const token = createUnsignedJwt({
      sub: 'user-123',
      org_id: 'org-123',
      iss: 'https://api.workos.com/',
      exp: Math.floor(Date.now() / 1000) + 300,
      padding: 'x'.repeat(160),
    });

    const result = await service.validateSession(token);

    expect(result).toBeNull();
    expect(mockLimit).not.toHaveBeenCalled();
  });

  it('rejects an expired WorkOS bearer JWT', async () => {
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    setJwks(service, publicKey);

    const token = await signWorkOSToken(
      privateKey,
      {
        sub: 'user-123',
        org_id: 'org-123',
      },
      Math.floor(Date.now() / 1000) - 60,
    );

    const result = await service.validateSession(token);

    expect(result).toBeNull();
    expect(mockLimit).not.toHaveBeenCalled();
  });

  it('accepts a valid WorkOS-shaped bearer JWT signed by the mocked JWKS', async () => {
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    setJwks(service, publicKey);

    const mockUser = {
      id: 'user-123',
      email: 'test@example.com',
      name: 'Test User',
      image: 'https://example.com/image.jpg',
    };
    mockLimit.mockResolvedValue([mockUser]);

    const token = await signWorkOSToken(privateKey, {
      sub: 'user-123',
      org_id: 'org-123',
      role: 'admin',
      permissions: ['meeting:write'],
    });

    const result = await service.validateSession(token);

    expect(result).toEqual({
      id: mockUser.id,
      workosId: 'user-123',
      email: mockUser.email,
      name: mockUser.name,
      image: mockUser.image,
      organizationId: 'org-123',
    });
  });

  it('accepts a valid WorkOS bearer JWT from a configured custom issuer', async () => {
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    setJwks(service, publicKey);
    setWorkOSIssuers(service, ['https://auth.example.com']);

    const mockUser = {
      id: 'user-123',
      email: 'test@example.com',
      name: 'Test User',
      image: 'https://example.com/image.jpg',
    };
    mockLimit.mockResolvedValue([mockUser]);

    const token = await signWorkOSToken(
      privateKey,
      {
        sub: 'user-123',
        org_id: 'org-123',
      },
      '5m',
      'https://auth.example.com/',
    );

    const result = await service.validateSession(token);

    expect(result).toEqual(
      expect.objectContaining({
        id: 'user-123',
        organizationId: 'org-123',
      }),
    );
  });

  it('accepts a valid WorkOS bearer JWT from the configured client-scoped issuer', async () => {
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    setJwks(service, publicKey);

    const mockUser = {
      id: 'user-123',
      email: 'test@example.com',
      name: 'Test User',
      image: 'https://example.com/image.jpg',
    };
    mockLimit.mockResolvedValue([mockUser]);

    const token = await signWorkOSToken(
      privateKey,
      {
        sub: 'user-123',
        org_id: 'org-123',
      },
      '5m',
      'https://api.workos.com/user_management/client-test',
    );

    const result = await service.validateSession(token);

    expect(result).toEqual(
      expect.objectContaining({
        id: 'user-123',
        organizationId: 'org-123',
      }),
    );
  });

  it('returns the session id only from a verified WorkOS bearer JWT', async () => {
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    setJwks(service, publicKey);

    const token = await signWorkOSToken(privateKey, {
      sub: 'user-123',
      sid: 'session_verified_123',
      org_id: 'org-123',
    });

    const result = await service.getVerifiedSessionId(token);

    expect(result).toBe('session_verified_123');
    expect(mockLimit).not.toHaveBeenCalled();
  });

  it('does not return a session id from an unsigned forged bearer JWT', async () => {
    const token = createUnsignedJwt({
      sub: 'user-123',
      sid: 'session_forged_123',
      org_id: 'org-123',
    });

    const result = await service.getVerifiedSessionId(token);

    expect(result).toBeNull();
    expect(mockLimit).not.toHaveBeenCalled();
  });

  it('rejects a validly signed WorkOS bearer JWT with an untrusted issuer', async () => {
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    setJwks(service, publicKey);

    const token = await signWorkOSToken(
      privateKey,
      {
        sub: 'user-123',
        org_id: 'org-123',
      },
      '5m',
      'https://evil.example.com/',
    );

    const result = await service.validateSession(token);

    expect(result).toBeNull();
    expect(mockLimit).not.toHaveBeenCalled();
  });

  it('rejects a validly signed WorkOS bearer JWT issued for another client', async () => {
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    setJwks(service, publicKey);
    const token = await signWorkOSToken(privateKey, {
      sub: 'user-123',
      client_id: 'client-attacker',
    });
    await expect(service.validateSession(token)).resolves.toBeNull();
  });

  it('should throw error if cookie password is too short', async () => {
    const mockConfigServiceShortPassword = {
      get: jest.fn(() => 'short'),
    };

    await expect(
      Test.createTestingModule({
        providers: [
          WorkOSSessionValidatorService,
          {
            provide: ConfigService,
            useValue: mockConfigServiceShortPassword,
          },
          {
            provide: DrizzleService,
            useValue: drizzleService,
          },
        ],
      }).compile(),
    ).rejects.toThrow('WORKOS_COOKIE_PASSWORD must be at least 32 characters');
  });
});

function sealSession(session: unknown, cookiePassword: string): string {
  const ALGORITHM = 'aes-256-gcm';
  const IV_LENGTH = 12;

  const iv = Buffer.alloc(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, Buffer.from(cookiePassword.slice(0, 32)), iv);

  const plaintext = JSON.stringify(session);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);

  const authTag = cipher.getAuthTag();
  const result = Buffer.concat([iv, encrypted, authTag]);
  return result.toString('base64');
}

function setJwks(service: WorkOSSessionValidatorService, publicKey: KeyLike): void {
  Object.defineProperty(service, 'jwks', {
    value: async () => publicKey,
  });
}

function setWorkOSIssuers(service: WorkOSSessionValidatorService, issuers: string[]): void {
  Object.defineProperty(service, 'workosIssuers', {
    value: new Set(issuers.map((issuer) => issuer.replace(/\/+$/, ''))),
  });
}

async function signWorkOSToken(
  privateKey: KeyLike,
  payload: Record<string, unknown>,
  expirationTime: string | number = '5m',
  issuer = 'https://api.workos.com/',
): Promise<string> {
  return new SignJWT({ client_id: 'client-test', ...payload })
    .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
    .setIssuer(issuer)
    .setIssuedAt()
    .setExpirationTime(expirationTime)
    .sign(privateKey);
}

function createUnsignedJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.`;
}
