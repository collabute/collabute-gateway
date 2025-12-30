import { Test, TestingModule } from '@nestjs/testing';
import { UnauthorizedException } from '@nestjs/common';
import { WorkOSSessionValidatorService } from './workos-session-validator.service';
import { ConfigService } from '@/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import { createCipheriv } from 'crypto';

describe('WorkOSSessionValidatorService', () => {
  let service: WorkOSSessionValidatorService;
  let drizzleService: jest.Mocked<DrizzleService>;
  let configService: jest.Mocked<ConfigService>;
  let mockLimit: jest.Mock;

  const mockCookiePassword = 'a'.repeat(32);

  beforeEach(async () => {
    const mockConfigService = {
      get: jest.fn((key: string) => {
        if (key === 'WORKOS_COOKIE_PASSWORD') return mockCookiePassword;
        return '';
      }),
    };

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
    configService = module.get(ConfigService);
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

  it('should return null when user not found in database', async () => {
    const validSession = {
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      userId: 'user-123',
      expiresAt: Date.now() + 10000,
    };

    const sealed = sealSession(validSession, mockCookiePassword);

    mockLimit.mockResolvedValue([]);

    const result = await service.validateSession(sealed);
    expect(result).toBeNull();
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
