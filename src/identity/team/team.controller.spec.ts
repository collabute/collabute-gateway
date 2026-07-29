import { ForbiddenException } from '@nestjs/common';
import type { RequestUser } from '@/identity/session/types';
import { Permission } from '@/identity/permissions/permissions.constants';
import { TeamController } from './team.controller';
import type { TeamService } from './team.service';

function requestUser(permissions: readonly string[]): RequestUser {
  const now = new Date('2026-07-12T00:00:00.000Z');
  return {
    id: 'user-1',
    email: 'owner@example.com',
    name: 'Owner',
    image: null,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
    session: {
      id: 'session-1',
      userId: 'user-1',
      token: '',
      expiresAt: now,
      createdAt: now,
      updatedAt: now,
      ipAddress: null,
      userAgent: null,
      activeOrganizationId: 'org-1',
    },
    activeOrganizationId: 'org-1',
    membership: {
      id: 'membership-1',
      organizationId: 'org-1',
      userId: 'user-1',
      role: 'owner',
      createdAt: now,
    },
    permissions,
    slackIdentity: null,
  };
}

describe('TeamController organization settings authorization', () => {
  const updateOrgSettings = jest.fn();
  const controller = new TeamController({ updateOrgSettings } as unknown as TeamService);

  beforeEach(() => {
    jest.clearAllMocks();
    updateOrgSettings.mockResolvedValue({ id: 'settings-1' });
  });

  it('allows profile fields with org:update without requiring policy:update', async () => {
    const user = requestUser([Permission.ORG_UPDATE]);

    await controller.updateOrgSettings(user, {
      displayName: 'Acme',
      timezone: 'Asia/Dubai',
    });

    expect(updateOrgSettings).toHaveBeenCalledWith('user-1', 'org-1', {
      displayName: 'Acme',
      timezone: 'Asia/Dubai',
    });
  });

  it.each([
    { allowMemberInvites: true },
    { requireAdminApproval: false },
    { meetingAutoShareMode: 'organization' as const },
    { meetingAutoShareUserIds: ['user-2'] },
  ])(
    'rejects policy field changes without policy:update: %p',
    async (updates) => {
      const user = requestUser([Permission.ORG_UPDATE]);

      await expect(controller.updateOrgSettings(user, updates)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(updateOrgSettings).not.toHaveBeenCalled();
    },
  );

  it('allows policy field changes with policy:update', async () => {
    const user = requestUser([Permission.ORG_UPDATE, Permission.POLICY_UPDATE]);

    await controller.updateOrgSettings(user, {
      allowMemberInvites: true,
      requireAdminApproval: false,
      meetingAutoShareMode: 'selected',
      meetingAutoShareUserIds: ['user-2'],
    });

    expect(updateOrgSettings).toHaveBeenCalledWith('user-1', 'org-1', {
      allowMemberInvites: true,
      requireAdminApproval: false,
      meetingAutoShareMode: 'selected',
      meetingAutoShareUserIds: ['user-2'],
    });
  });
});
