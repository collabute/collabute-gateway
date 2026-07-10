import {
  DefaultRolePermissions,
  Permission,
  Role,
  roleHasPermission,
} from './permissions.constants';

describe('meeting capture permissions', () => {
  it('lets members view and use visible capture without managing workspace policy', () => {
    expect(roleHasPermission(Role.MEMBER, Permission.MEETING_CAPTURE_VIEW)).toBe(true);
    expect(roleHasPermission(Role.MEMBER, Permission.MEETING_CAPTURE_USE)).toBe(true);
    expect(roleHasPermission(Role.MEMBER, Permission.MEETING_CAPTURE_MANAGE)).toBe(false);
  });

  it('reserves workspace capture policy management for admins and owners', () => {
    expect(roleHasPermission(Role.PM, Permission.MEETING_CAPTURE_MANAGE)).toBe(false);
    expect(roleHasPermission(Role.ADMIN, Permission.MEETING_CAPTURE_MANAGE)).toBe(true);
    expect(roleHasPermission(Role.OWNER, Permission.MEETING_CAPTURE_MANAGE)).toBe(true);
    expect(new Set(DefaultRolePermissions[Role.ADMIN]).size).toBe(
      DefaultRolePermissions[Role.ADMIN].length,
    );
  });
});
