/**
 * Permission taxonomy for organization-level access control.
 *
 * Permissions are grouped by domain and assigned to roles via default mappings.
 * This file is the single source of truth for permission definitions.
 */

/**
 * All available permissions in the system.
 * Format: domain:action
 */
export const Permission = {
  // Organization profile management
  ORG_VIEW: 'org:view',
  ORG_UPDATE: 'org:update',
  ORG_DELETE: 'org:delete',

  // Member management
  MEMBER_VIEW: 'member:view',
  MEMBER_INVITE: 'member:invite',
  MEMBER_REMOVE: 'member:remove',
  MEMBER_ROLE_UPDATE: 'member:role_update',

  // Integration management
  INTEGRATION_VIEW: 'integration:view',
  INTEGRATION_CONNECT: 'integration:connect',
  INTEGRATION_DISCONNECT: 'integration:disconnect',
  INTEGRATION_CONFIGURE: 'integration:configure',

  // Meeting management
  MEETING_VIEW: 'meeting:view',
  MEETING_CREATE: 'meeting:create',
  MEETING_DELETE: 'meeting:delete',
  MEETING_EXPORT: 'meeting:export',
  MEETING_SHARE: 'meeting:share',

  // Visible meeting-bot capture and workspace auto-join policy controls.
  MEETING_CAPTURE_VIEW: 'meeting_capture:view',
  MEETING_CAPTURE_USE: 'meeting_capture:use',
  MEETING_CAPTURE_MANAGE: 'meeting_capture:manage',

  // Task management
  TASK_VIEW: 'task:view',
  TASK_CREATE: 'task:create',
  TASK_DELETE: 'task:delete',
  TASK_SYNC: 'task:sync',

  // Activity/audit log
  ACTIVITY_VIEW: 'activity:view',

  // Policies management
  POLICY_VIEW: 'policy:view',
  POLICY_UPDATE: 'policy:update',
} as const;

export type PermissionKey = keyof typeof Permission;
export type PermissionValue = (typeof Permission)[PermissionKey];

/**
 * Available roles in the system.
 * Ordered from least to most privileged.
 */
export const Role = {
  MEMBER: 'member',
  PM: 'pm',
  ADMIN: 'admin',
  OWNER: 'owner',
} as const;

export type RoleKey = keyof typeof Role;
export type RoleValue = (typeof Role)[RoleKey];

/**
 * Default permission assignments per role.
 * - member: basic view + create permissions
 * - admin: member permissions + management actions
 * - owner: admin permissions + destructive/policy actions
 */
export const DefaultRolePermissions: Record<RoleValue, readonly PermissionValue[]> = {
  [Role.MEMBER]: [
    Permission.ORG_VIEW,
    Permission.MEMBER_VIEW,
    Permission.INTEGRATION_VIEW,
    Permission.MEETING_VIEW,
    Permission.MEETING_CREATE,
    Permission.MEETING_CAPTURE_VIEW,
    Permission.MEETING_CAPTURE_USE,
    Permission.TASK_VIEW,
    Permission.TASK_CREATE,
    Permission.TASK_SYNC,
  ],
  [Role.PM]: [
    Permission.ORG_VIEW,
    Permission.MEMBER_VIEW,
    Permission.INTEGRATION_VIEW,
    Permission.MEETING_VIEW,
    Permission.MEETING_CREATE,
    Permission.MEETING_EXPORT,
    Permission.MEETING_SHARE,
    Permission.MEETING_CAPTURE_VIEW,
    Permission.MEETING_CAPTURE_USE,
    Permission.TASK_VIEW,
    Permission.TASK_CREATE,
    Permission.TASK_SYNC,
    Permission.ACTIVITY_VIEW,
  ],
  [Role.ADMIN]: [
    // All member permissions
    Permission.ORG_VIEW,
    Permission.MEMBER_VIEW,
    Permission.INTEGRATION_VIEW,
    Permission.MEETING_VIEW,
    Permission.MEETING_CREATE,
    Permission.TASK_VIEW,
    Permission.TASK_CREATE,
    Permission.TASK_SYNC,
    // Admin-specific
    Permission.ORG_UPDATE,
    Permission.MEMBER_INVITE,
    Permission.MEMBER_REMOVE,
    Permission.MEMBER_ROLE_UPDATE,
    Permission.INTEGRATION_CONNECT,
    Permission.INTEGRATION_DISCONNECT,
    Permission.INTEGRATION_CONFIGURE,
    Permission.MEETING_DELETE,
    Permission.MEETING_EXPORT,
    Permission.MEETING_SHARE,
    Permission.MEETING_CAPTURE_VIEW,
    Permission.MEETING_CAPTURE_USE,
    Permission.MEETING_CAPTURE_MANAGE,
    Permission.TASK_DELETE,
    Permission.ACTIVITY_VIEW,
    Permission.POLICY_VIEW,
  ],
  [Role.OWNER]: [
    // All admin permissions
    Permission.ORG_VIEW,
    Permission.ORG_UPDATE,
    Permission.MEMBER_VIEW,
    Permission.MEMBER_INVITE,
    Permission.MEMBER_REMOVE,
    Permission.MEMBER_ROLE_UPDATE,
    Permission.INTEGRATION_VIEW,
    Permission.INTEGRATION_CONNECT,
    Permission.INTEGRATION_DISCONNECT,
    Permission.INTEGRATION_CONFIGURE,
    Permission.MEETING_VIEW,
    Permission.MEETING_CREATE,
    Permission.MEETING_DELETE,
    Permission.MEETING_EXPORT,
    Permission.MEETING_SHARE,
    Permission.MEETING_CAPTURE_VIEW,
    Permission.MEETING_CAPTURE_USE,
    Permission.MEETING_CAPTURE_MANAGE,
    Permission.TASK_VIEW,
    Permission.TASK_CREATE,
    Permission.TASK_DELETE,
    Permission.TASK_SYNC,
    Permission.ACTIVITY_VIEW,
    Permission.POLICY_VIEW,
    // Owner-specific
    Permission.ORG_DELETE,
    Permission.POLICY_UPDATE,
  ],
} as const;

/**
 * Integration types in the system.
 * Used for integration-specific permission checks.
 */
export const IntegrationType = {
  LINEAR: 'linear',
  JIRA: 'jira',
  SLACK: 'slack',
  MICROSOFT_TEAMS: 'microsoft_teams',
  IMESSAGE: 'imessage',
  GOOGLE_CALENDAR: 'google_calendar',
  OUTLOOK_CALENDAR: 'outlook_calendar',
  CALDAV_CALENDAR: 'caldav_calendar',
  CALENDLY: 'calendly',
  CALCOM: 'calcom',
  GMAIL: 'gmail',
  VERCEL: 'vercel',
  GITHUB: 'github',
  POSTHOG: 'posthog',
  NOTION: 'notion',
  CURSOR: 'cursor',
  TEMBO: 'tembo',
  DEVIN: 'devin',
  GRANOLA: 'granola',
} as const;

export type IntegrationTypeKey = keyof typeof IntegrationType;
export type IntegrationTypeValue = (typeof IntegrationType)[IntegrationTypeKey];

/**
 * Schema default for `organization_integration_settings.allowed_roles`.
 * Used when a coding-agent (cursor/tembo/devin) settings row has not been created yet — do not
 * treat a missing row as allow-all.
 */
export const DEFAULT_INTEGRATION_ALLOWED_ROLES: readonly RoleValue[] = [
  Role.ADMIN,
  Role.OWNER,
];

/**
 * Integration ownership model.
 * - org: Integration is shared across all org members (e.g., Linear workspace)
 * - user: Integration is per-user within org (e.g., Gmail, Google Calendar)
 */
export const IntegrationOwnership: Record<IntegrationTypeValue, 'org' | 'user'> = {
  [IntegrationType.LINEAR]: 'org',
  [IntegrationType.JIRA]: 'org',
  [IntegrationType.SLACK]: 'org',
  [IntegrationType.MICROSOFT_TEAMS]: 'org',
  [IntegrationType.IMESSAGE]: 'user',
  [IntegrationType.GOOGLE_CALENDAR]: 'user',
  [IntegrationType.OUTLOOK_CALENDAR]: 'user',
  [IntegrationType.CALDAV_CALENDAR]: 'user',
  [IntegrationType.CALENDLY]: 'user',
  [IntegrationType.CALCOM]: 'user',
  [IntegrationType.GMAIL]: 'user',
  [IntegrationType.VERCEL]: 'org',
  [IntegrationType.GITHUB]: 'org',
  [IntegrationType.POSTHOG]: 'org',
  [IntegrationType.NOTION]: 'user',
  [IntegrationType.CURSOR]: 'org',
  [IntegrationType.TEMBO]: 'org',
  [IntegrationType.DEVIN]: 'org',
  [IntegrationType.GRANOLA]: 'user',
} as const;

/**
 * Helper to check if a role has a specific permission.
 */
export function roleHasPermission(role: RoleValue, permission: PermissionValue): boolean {
  return DefaultRolePermissions[role]?.includes(permission) ?? false;
}

/**
 * Get all permissions for a role.
 */
export function getPermissionsForRole(role: RoleValue): readonly PermissionValue[] {
  return DefaultRolePermissions[role] ?? [];
}

/**
 * Check if role1 is at least as privileged as role2.
 */
export function isRoleAtLeast(role1: RoleValue, role2: RoleValue): boolean {
  const roleOrder: RoleValue[] = [Role.MEMBER, Role.PM, Role.ADMIN, Role.OWNER];
  return roleOrder.indexOf(role1) >= roleOrder.indexOf(role2);
}
