import { Test, TestingModule } from '@nestjs/testing';
import { UnauthorizedException, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from './auth.guard';
import { SessionExtractionService } from '@/identity/session/services/session-extraction.service';
import { SessionResolverService } from '@/identity/session/services/session-resolver.service';
import { ConfigService } from '@/core/config/config.service';
import {
  SESSION_VALIDATOR,
  SESSION_ENRICHER,
} from '@/identity/session/interfaces/session-validator.interface';
import { ROUTE_REGISTRY } from '@/edge/routing/interfaces/route-registry.interface';

describe('AuthGuard', () => {
  let guard: AuthGuard;
  let reflector: Reflector;
  let sessionExtraction: jest.Mocked<SessionExtractionService>;
  let sessionValidator: jest.Mocked<{
    validateSession: jest.Mock;
    getVerifiedSessionId: jest.Mock;
  }>;
  let sessionEnricher: jest.Mocked<{ enrichUser: jest.Mock }>;
  let routeRegistry: jest.Mocked<{ isPublicRoute: jest.Mock }>;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthGuard,
        {
          provide: Reflector,
          useValue: {
            getAllAndOverride: jest.fn(),
          },
        },
        {
          provide: SessionExtractionService,
          useValue: {
            extractSessionToken: jest.fn(),
            extractSessionTokenWithSource: jest.fn(),
          },
        },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) => (key === 'SESSION_CACHE_TTL_MS' ? 30_000 : undefined)),
          },
        },
        {
          provide: SESSION_VALIDATOR,
          useValue: {
            validateSession: jest.fn(),
            getVerifiedSessionId: jest.fn(),
          },
        },
        {
          provide: SESSION_ENRICHER,
          useValue: {
            enrichUser: jest.fn(),
          },
        },
        // Real resolver on top of the validator/enricher mocks — the guard
        // now goes through the caching resolver.
        SessionResolverService,
        {
          provide: ROUTE_REGISTRY,
          useValue: {
            isPublicRoute: jest.fn(),
          },
        },
      ],
    }).compile();

    guard = module.get<AuthGuard>(AuthGuard);
    reflector = module.get<Reflector>(Reflector);
    sessionExtraction = module.get(SessionExtractionService);
    sessionValidator = module.get(SESSION_VALIDATOR);
    sessionEnricher = module.get(SESSION_ENRICHER);
    routeRegistry = module.get(ROUTE_REGISTRY);
  });

  it('should be defined', () => {
    expect(guard).toBeDefined();
  });

  it('should allow public routes decorated with @Public()', async () => {
    const mockContext = createMockContext('/api/test');
    (reflector.getAllAndOverride as jest.Mock).mockReturnValue(true);

    const result = await guard.canActivate(mockContext);
    expect(result).toBe(true);
  });

  it('should allow public routes from registry', async () => {
    const mockContext = createMockContext('/health');
    (reflector.getAllAndOverride as jest.Mock).mockReturnValue(false);
    routeRegistry.isPublicRoute.mockReturnValue(true);

    const result = await guard.canActivate(mockContext);
    expect(result).toBe(true);
  });

  it('should throw UnauthorizedException when no token provided', async () => {
    const mockContext = createMockContext('/api/protected');
    (reflector.getAllAndOverride as jest.Mock).mockReturnValue(false);
    routeRegistry.isPublicRoute.mockReturnValue(false);
    sessionExtraction.extractSessionTokenWithSource.mockReturnValue(undefined);

    await expect(guard.canActivate(mockContext)).rejects.toThrow(UnauthorizedException);
    await expect(guard.canActivate(mockContext)).rejects.toThrow('No session provided');
  });

  it('rejects unsigned speaker-session access without a user session', async () => {
    const mockContext = createMockContext('/api/meeting-capture/browser/speaker-sessions/resolve');
    (reflector.getAllAndOverride as jest.Mock).mockReturnValue(false);
    routeRegistry.isPublicRoute.mockReturnValue(false);
    sessionExtraction.extractSessionTokenWithSource.mockReturnValue(undefined);

    await expect(guard.canActivate(mockContext)).rejects.toThrow('No session provided');
    expect(routeRegistry.isPublicRoute).toHaveBeenCalledWith(
      '/api/meeting-capture/browser/speaker-sessions/resolve',
    );
  });

  it('should throw UnauthorizedException when session is invalid', async () => {
    const mockContext = createMockContext('/api/protected');
    (reflector.getAllAndOverride as jest.Mock).mockReturnValue(false);
    routeRegistry.isPublicRoute.mockReturnValue(false);
    sessionExtraction.extractSessionTokenWithSource.mockReturnValue({
      token: 'invalid-token',
      source: 'bearer',
    });
    sessionValidator.validateSession.mockResolvedValue(null);

    await expect(guard.canActivate(mockContext)).rejects.toThrow(UnauthorizedException);
    await expect(guard.canActivate(mockContext)).rejects.toThrow('Invalid or expired session');
  });

  it('should throw UnauthorizedException when user enrichment fails', async () => {
    const mockContext = createMockContext('/api/protected');
    (reflector.getAllAndOverride as jest.Mock).mockReturnValue(false);
    routeRegistry.isPublicRoute.mockReturnValue(false);
    sessionExtraction.extractSessionTokenWithSource.mockReturnValue({
      token: 'valid-token',
      source: 'bearer',
    });
    sessionValidator.validateSession.mockResolvedValue({
      id: 'user-123',
      workosId: 'workos-123',
      email: 'test@example.com',
      name: 'Test User',
      image: null,
    });
    sessionEnricher.enrichUser.mockResolvedValue(null);

    await expect(guard.canActivate(mockContext)).rejects.toThrow(UnauthorizedException);
    await expect(guard.canActivate(mockContext)).rejects.toThrow('Invalid or expired session');
  });

  it('should allow access with valid session and set user on request', async () => {
    const mockRequest = { path: '/api/protected', headers: {} };
    const mockContext = createMockContext('/api/protected', mockRequest);

    const mockEnrichedUser = {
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
        token: 'valid-token',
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
      slackIdentity: null,
    };

    (reflector.getAllAndOverride as jest.Mock).mockReturnValue(false);
    routeRegistry.isPublicRoute.mockReturnValue(false);
    sessionExtraction.extractSessionTokenWithSource.mockReturnValue({
      token: 'valid-token',
      source: 'bearer',
    });
    sessionValidator.validateSession.mockResolvedValue({
      id: 'user-123',
      workosId: 'workos-123',
      email: 'test@example.com',
      name: 'Test User',
      image: null,
    });
    sessionEnricher.enrichUser.mockResolvedValue(mockEnrichedUser);

    const result = await guard.canActivate(mockContext);

    expect(result).toBe(true);
    expect(mockRequest).toHaveProperty('user', mockEnrichedUser);

    // Second request with the same token is served from the resolver cache.
    const secondRequest = { path: '/api/protected', headers: {} };
    const secondContext = createMockContext('/api/protected', secondRequest);
    await guard.canActivate(secondContext);

    expect(secondRequest).toHaveProperty('user', mockEnrichedUser);
    expect(sessionValidator.validateSession).toHaveBeenCalledTimes(1);
    expect(sessionEnricher.enrichUser).toHaveBeenCalledTimes(1);
  });
});

function createMockContext(path: string, request: Record<string, unknown> = {}): ExecutionContext {
  request.path ??= path;
  request.headers ??= {};

  return {
    switchToHttp: () => ({
      getRequest: () => request,
    }),
    getHandler: () => ({}),
    getClass: () => ({}),
  } as never;
}
