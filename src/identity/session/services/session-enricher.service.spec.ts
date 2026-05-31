import { Test, TestingModule } from '@nestjs/testing';
import { SessionEnricherService } from './session-enricher.service';
import { DrizzleService } from '@/database/drizzle.service';
import { JITProvisioningService } from './jit-provisioning.service';
import type { SessionUser } from '../types';

describe('SessionEnricherService', () => {
  let service: SessionEnricherService;

  let mockLimit: jest.Mock;

  beforeEach(async () => {
    mockLimit = jest.fn();

    const queryWithLimit = {
      where: jest.fn().mockReturnValue({
        limit: mockLimit,
      }),
    };
    const mockDb = {
      select: jest.fn().mockReturnValue({
        from: jest.fn().mockReturnValue({
          ...queryWithLimit,
          leftJoin: jest.fn().mockReturnValue(queryWithLimit),
        }),
      }),
    };

    const mockDrizzleService = {
      db: mockDb,
    };
    const mockJitProvisioningService = {
      resolveUserId: jest.fn().mockResolvedValue(null),
      provisionUser: jest.fn().mockImplementation(
        (
          id: string,
          email: string,
          name: string | null,
          _image: string | null,
          organizationId?: string,
        ) => ({
          id,
          email,
          name,
          organizationId: organizationId ?? null,
          membership: null,
        }),
      ),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SessionEnricherService,
        {
          provide: DrizzleService,
          useValue: mockDrizzleService,
        },
        {
          provide: JITProvisioningService,
          useValue: mockJitProvisioningService,
        },
      ],
    }).compile();

    service = module.get<SessionEnricherService>(SessionEnricherService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('falls back to provisioned user when user is not found', async () => {
    const sessionUser: SessionUser = {
      id: 'user-123',
      workosId: 'workos-123',
      email: 'test@example.com',
      name: 'Test User',
      image: null,
    };

    mockLimit.mockResolvedValueOnce([]);

    const result = await service.enrichUser(sessionUser);
    expect(result).toBeDefined();
    expect(result?.id).toBe(sessionUser.id);
    expect(result?.email).toBe(sessionUser.email);
  });

  it('should enrich user with membership and slack identity', async () => {
    const sessionUser: SessionUser = {
      id: 'user-123',
      workosId: 'workos-123',
      email: 'test@example.com',
      name: 'Test User',
      image: null,
    };

    const mockUser = {
      id: 'user-123',
      email: 'test@example.com',
      name: 'Test User',
      image: null,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const mockSlackIdentity = {
      id: 'slack-id-123',
      userId: 'user-123',
      workspaceId: 'workspace-123',
      slackUserId: 'U123ABC',
      slackUsername: 'testuser',
      slackEmail: 'test@example.com',
      slackDisplayName: 'Test User',
      slackAvatar: 'https://example.com/avatar.jpg',
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const mockMembership = {
      id: 'member-123',
      organizationId: 'org-123',
      userId: 'user-123',
      role: 'owner',
      createdAt: new Date(),
    };

    mockLimit
      .mockResolvedValueOnce([{ user: mockUser, slackIdentity: mockSlackIdentity }])
      .mockResolvedValueOnce([mockMembership]);

    const result = await service.enrichUser(sessionUser);

    expect(result).toBeDefined();
    expect(result?.id).toBe(mockUser.id);
    expect(result?.email).toBe(mockUser.email);
    expect(result?.activeOrganizationId).toBe(mockMembership.organizationId);
    expect(result?.membership).toEqual(mockMembership);
    expect(result?.slackIdentity).toEqual(mockSlackIdentity);
  });

  it('should enrich user without membership', async () => {
    const sessionUser: SessionUser = {
      id: 'user-123',
      workosId: 'workos-123',
      email: 'test@example.com',
      name: 'Test User',
      image: null,
    };

    const mockUser = {
      id: 'user-123',
      email: 'test@example.com',
      name: 'Test User',
      image: null,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    mockLimit
      .mockResolvedValueOnce([{ user: mockUser, slackIdentity: null }])
      .mockResolvedValueOnce([]);

    const result = await service.enrichUser(sessionUser);

    expect(result).toBeDefined();
    expect(result?.activeOrganizationId).toBeNull();
    expect(result?.membership).toBeNull();
    expect(result?.slackIdentity).toBeNull();
  });

  it('falls back to session user on database error', async () => {
    const sessionUser: SessionUser = {
      id: 'user-123',
      workosId: 'workos-123',
      email: 'test@example.com',
      name: 'Test User',
      image: null,
    };

    mockLimit.mockRejectedValue(new Error('Database error'));

    const result = await service.enrichUser(sessionUser);
    expect(result).toBeDefined();
    expect(result?.id).toBe(sessionUser.id);
    expect(result?.membership).toBeNull();
  });
});
