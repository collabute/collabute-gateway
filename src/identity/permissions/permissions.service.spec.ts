import type { DrizzleService } from '@/database/drizzle.service';
import { IntegrationType, Role } from './permissions.constants';
import { PermissionsService } from './permissions.service';

describe('PermissionsService integration management', () => {
  it('allows a member to use PostHog when Member is enabled', async () => {
    const query = {
      from: jest.fn(),
      where: jest.fn(),
      limit: jest.fn(async () => [
        {
          enabled: true,
          allowedRoles: ['member', 'pm', 'admin', 'owner'],
        },
      ]),
    };
    query.from.mockReturnValue(query);
    query.where.mockReturnValue(query);

    const drizzle = {
      db: {
        select: jest.fn(() => query),
      },
    } as unknown as DrizzleService;
    const permissions = new PermissionsService(drizzle);

    await expect(
      permissions.canUseIntegration(
        {
          userId: 'member-1',
          organizationId: 'org-1',
          role: Role.MEMBER,
        },
        IntegrationType.POSTHOG,
      ),
    ).resolves.toBe(true);
  });

  it('allows an admin to reconnect a disabled PostHog integration', async () => {
    const query = {
      from: jest.fn(),
      where: jest.fn(),
      limit: jest.fn(async () => [
        {
          enabled: false,
          allowedRoles: ['admin', 'owner'],
        },
      ]),
    };
    query.from.mockReturnValue(query);
    query.where.mockReturnValue(query);

    const drizzle = {
      db: {
        select: jest.fn(() => query),
      },
    } as unknown as DrizzleService;
    const permissions = new PermissionsService(drizzle);

    await expect(
      permissions.canManageIntegration(
        {
          userId: 'admin-1',
          organizationId: 'org-1',
          role: Role.ADMIN,
        },
        IntegrationType.POSTHOG,
        'connect',
      ),
    ).resolves.toBe(true);
  });

  it('still allows members Linear when no settings row exists', async () => {
    const query = {
      from: jest.fn(),
      where: jest.fn(),
      limit: jest.fn(async () => []),
    };
    query.from.mockReturnValue(query);
    query.where.mockReturnValue(query);

    const drizzle = {
      db: {
        select: jest.fn(() => query),
      },
    } as unknown as DrizzleService;
    const permissions = new PermissionsService(drizzle);

    await expect(
      permissions.canUseIntegration(
        {
          userId: 'member-1',
          organizationId: 'org-1',
          role: Role.MEMBER,
        },
        IntegrationType.LINEAR,
      ),
    ).resolves.toBe(true);
  });

  it('denies members Cursor/Tembo/Devin when no settings row exists', async () => {
    const query = {
      from: jest.fn(),
      where: jest.fn(),
      limit: jest.fn(async () => []),
    };
    query.from.mockReturnValue(query);
    query.where.mockReturnValue(query);

    const drizzle = {
      db: {
        select: jest.fn(() => query),
      },
    } as unknown as DrizzleService;
    const permissions = new PermissionsService(drizzle);
    const member = {
      userId: 'member-1',
      organizationId: 'org-1',
      role: Role.MEMBER,
    };

    await expect(permissions.canUseIntegration(member, IntegrationType.CURSOR)).resolves.toBe(
      false,
    );
    await expect(permissions.canUseIntegration(member, IntegrationType.TEMBO)).resolves.toBe(
      false,
    );
    await expect(permissions.canUseIntegration(member, IntegrationType.DEVIN)).resolves.toBe(
      false,
    );
  });

  it('lists the coding agents a role may use in one query', async () => {
    const where = jest.fn(async () => [
      { integrationType: 'devin', enabled: true, allowedRoles: ['member', 'admin', 'owner'] },
      { integrationType: 'tembo', enabled: false, allowedRoles: ['member', 'admin', 'owner'] },
    ]);
    const select = jest.fn(() => ({ from: jest.fn(() => ({ where })) }));
    const permissions = new PermissionsService({ db: { select } } as unknown as DrizzleService);
    const member = { userId: 'member-1', organizationId: 'org-1', role: Role.MEMBER };
    const admin = { ...member, role: Role.ADMIN };

    // Cursor has no row (admin/owner default), Tembo is disabled, Devin allows members.
    await expect(permissions.usableCodingAgents(member)).resolves.toEqual(['devin']);
    await expect(permissions.usableCodingAgents(admin)).resolves.toEqual(['cursor', 'devin']);
    await expect(permissions.canUseCodingAgent(member)).resolves.toBe(true);
    expect(select).toHaveBeenCalledTimes(3);
  });

  it('denies members every coding agent when no settings rows exist', async () => {
    const where = jest.fn(async () => []);
    const permissions = new PermissionsService({
      db: { select: jest.fn(() => ({ from: jest.fn(() => ({ where })) })) },
    } as unknown as DrizzleService);
    const member = { userId: 'member-1', organizationId: 'org-1', role: Role.MEMBER };

    await expect(permissions.usableCodingAgents(member)).resolves.toEqual([]);
    await expect(permissions.canUseCodingAgent(member)).resolves.toBe(false);
  });

  it('allows admins Cursor when no settings row exists', async () => {
    const query = {
      from: jest.fn(),
      where: jest.fn(),
      limit: jest.fn(async () => []),
    };
    query.from.mockReturnValue(query);
    query.where.mockReturnValue(query);

    const drizzle = {
      db: {
        select: jest.fn(() => query),
      },
    } as unknown as DrizzleService;
    const permissions = new PermissionsService(drizzle);

    await expect(
      permissions.canUseIntegration(
        {
          userId: 'admin-1',
          organizationId: 'org-1',
          role: Role.ADMIN,
        },
        IntegrationType.CURSOR,
      ),
    ).resolves.toBe(true);
  });
});
