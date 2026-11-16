import { Test, TestingModule } from '@nestjs/testing';
import {
  SessionEnricherService,
  pickPreferredMembership,
  type MembershipBillingRow,
} from './session-enricher.service';
import { DrizzleService } from '@/database/drizzle.service';
import { DeletedWorkosUserError, JITProvisioningService } from './jit-provisioning.service';
import type { SessionUser } from '../types';

describe('SessionEnricherService', () => {
  let service: SessionEnricherService;

  let mockLimit: jest.Mock;
  let jitProvisioning: { provisionUser: jest.Mock };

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
      provisionUser: jest
        .fn()
        .mockImplementation(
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
    jitProvisioning = module.get(JITProvisioningService);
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

  it('rejects a still-valid token whose WorkOS user was deleted', async () => {
    mockLimit.mockResolvedValueOnce([]);
    jitProvisioning.provisionUser.mockRejectedValueOnce(new DeletedWorkosUserError('user-123'));

    const result = await service.enrichUser({
      id: 'user-123',
      workosId: 'user-123',
      email: 'gone@example.com',
      name: null,
      image: null,
    });

    expect(result).toBeNull();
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
      .mockResolvedValueOnce([mockMembership])
      .mockResolvedValueOnce([]);

    const result = await service.enrichUser(sessionUser);

    expect(result).toBeDefined();
    expect(result?.id).toBe(mockUser.id);
    expect(result?.email).toBe(mockUser.email);
    expect(result?.activeOrganizationId).toBe(mockMembership.organizationId);
    expect(result?.membership).toEqual(mockMembership);
    expect(result?.slackIdentity).toEqual(mockSlackIdentity);
  });

  it('does not let an ambient token org displace the subscribed workspace', async () => {
    const sessionUser: SessionUser = {
      id: 'user-123',
      workosId: 'workos-123',
      email: 'test@example.com',
      name: 'Test User',
      image: null,
      organizationId: 'org-free',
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
    const freeMembership = {
      id: 'member-free',
      organizationId: 'org-free',
      userId: 'user-123',
      role: 'member',
      createdAt: new Date('2026-06-01T00:00:00Z'),
      billingStatus: null,
      billingTier: null,
    };
    const paidMembership = {
      id: 'member-paid',
      organizationId: 'org-paid',
      userId: 'user-123',
      role: 'owner',
      createdAt: new Date('2026-01-01T00:00:00Z'),
      billingStatus: 'active',
      billingTier: 'small_teams',
    };

    mockLimit
      .mockResolvedValueOnce([{ user: mockUser, slackIdentity: null }])
      .mockResolvedValueOnce([freeMembership, paidMembership])
      .mockResolvedValueOnce([{ name: 'Paid workspace' }]);

    const result = await service.enrichUser(sessionUser);

    expect(result?.activeOrganizationId).toBe('org-paid');
    expect(result?.membership?.id).toBe('member-paid');
    expect(result?.organizationName).toBe('Paid workspace');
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

  describe('pickPreferredMembership', () => {
    const row = (
      over: Partial<MembershipBillingRow> & { id?: string },
    ): MembershipBillingRow & { id: string } => ({
      id: over.id ?? 'm',
      role: over.role ?? 'member',
      createdAt: over.createdAt ?? new Date('2026-01-01T00:00:00Z'),
      billingStatus: over.billingStatus ?? null,
      billingTier: over.billingTier ?? null,
    });

    it('returns null when there are no memberships', () => {
      expect(pickPreferredMembership([])).toBeNull();
    });

    it('prefers a subscribed org over an unsubscribed one regardless of array order', () => {
      // Regression for the billing bug: a subscribed user in a second
      // free/canceled org was being resolved to the unsubscribed org.
      const free = row({ id: 'free', billingStatus: 'canceled', billingTier: 'free' });
      const paid = row({ id: 'paid', billingStatus: 'active', billingTier: 'small_teams' });
      expect(pickPreferredMembership([free, paid])!.id).toBe('paid');
      expect(pickPreferredMembership([paid, free])!.id).toBe('paid');
    });

    it('does not let a higher role on an unsubscribed org win over a subscribed org', () => {
      const ownerFree = row({
        id: 'ownerFree',
        role: 'owner',
        billingStatus: 'canceled',
        billingTier: 'free',
      });
      const memberPaid = row({
        id: 'memberPaid',
        role: 'member',
        billingStatus: 'active',
        billingTier: 'small_teams',
      });
      expect(pickPreferredMembership([ownerFree, memberPaid])!.id).toBe('memberPaid');
    });

    it('breaks ties between subscribed orgs by role then oldest membership', () => {
      const adminNew = row({
        id: 'adminNew',
        role: 'admin',
        billingStatus: 'active',
        billingTier: 'small_teams',
        createdAt: new Date('2026-05-01T00:00:00Z'),
      });
      const ownerOld = row({
        id: 'ownerOld',
        role: 'owner',
        billingStatus: 'active',
        billingTier: 'small_teams',
        createdAt: new Date('2026-02-01T00:00:00Z'),
      });
      expect(pickPreferredMembership([adminNew, ownerOld])!.id).toBe('ownerOld');

      const ownerA = row({
        id: 'older',
        role: 'owner',
        billingStatus: 'active',
        billingTier: 'small_teams',
        createdAt: new Date('2026-02-01T00:00:00Z'),
      });
      const ownerB = row({
        id: 'newer',
        role: 'owner',
        billingStatus: 'active',
        billingTier: 'small_teams',
        createdAt: new Date('2026-03-01T00:00:00Z'),
      });
      expect(pickPreferredMembership([ownerB, ownerA])!.id).toBe('older');
    });

    it('treats trialing as a paid status', () => {
      const free = row({ id: 'free', billingStatus: 'canceled', billingTier: 'free' });
      const trial = row({ id: 'trial', billingStatus: 'trialing', billingTier: 'small_teams' });
      expect(pickPreferredMembership([free, trial])!.id).toBe('trial');
    });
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
