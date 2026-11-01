import {
  DefaultRolePermissions,
  Permission,
  Role,
  roleHasPermission,
} from './permissions.constants';

describe('meeting capture permissions', () => {
  it('lets every role use browser companion speaker labels', () => {
    for (const role of Object.values(Role)) {
      expect(roleHasPermission(role, Permission.MEETING_CAPTURE_USE)).toBe(true);
    }
  });

  it('no longer grants the retired meeting bot view and policy permissions', () => {
    const values: string[] = Object.values(Permission);
    expect(values).not.toContain('meeting_capture:view');
    expect(values).not.toContain('meeting_capture:manage');
    for (const role of Object.values(Role)) {
      const granted = DefaultRolePermissions[role] as readonly string[];
      expect(granted).not.toContain('meeting_capture:view');
      expect(granted).not.toContain('meeting_capture:manage');
      expect(new Set(granted).size).toBe(granted.length);
    }
  });
});
