import { Injectable } from '@nestjs/common';
import { eq, and, desc, inArray } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import {
  CODING_AGENT_PROVIDERS,
  type CodingAgentProvider,
} from '@/database/schema/coding-agent-connections';
import {
  organizationSettings,
  organizationIntegrationSettings,
  organizationActivityLog,
} from '@/database/schema/organization-settings';
import {
  DEFAULT_INTEGRATION_ALLOWED_ROLES,
  Permission,
  PermissionValue,
  RoleValue,
  IntegrationTypeValue,
  roleHasPermission,
  getPermissionsForRole,
} from './permissions.constants';

export interface PermissionContext {
  userId: string;
  organizationId: string;
  role: RoleValue;
}

export interface ActivityLogEntry {
  action: string;
  resourceType: string;
  resourceId?: string;
  metadata?: Record<string, unknown>;
  ipAddress?: string;
  userAgent?: string;
}

@Injectable()
export class PermissionsService {
  constructor(private readonly drizzle: DrizzleService) {}

  /**
   * Check if a user has a specific permission based on their role.
   */
  hasPermission(context: PermissionContext, permission: PermissionValue): boolean {
    return roleHasPermission(context.role, permission);
  }

  /**
   * Get all permissions for a user based on their role.
   */
  getEffectivePermissions(context: PermissionContext): readonly PermissionValue[] {
    return getPermissionsForRole(context.role);
  }

  /**
   * Whether the user may launch the given coding agent, or with no provider,
   * at least one of them.
   */
  async canUseCodingAgent(
    context: PermissionContext,
    provider?: CodingAgentProvider | null,
  ): Promise<boolean> {
    if (provider) return this.canUseIntegration(context, provider);
    return (await this.usableCodingAgents(context)).length > 0;
  }

  /** The coding agents this user may launch, in one settings query. */
  async usableCodingAgents(context: PermissionContext): Promise<CodingAgentProvider[]> {
    if (!this.hasPermission(context, Permission.INTEGRATION_VIEW)) return [];

    const rows = await this.drizzle.db
      .select()
      .from(organizationIntegrationSettings)
      .where(
        and(
          eq(organizationIntegrationSettings.organizationId, context.organizationId),
          inArray(organizationIntegrationSettings.integrationType, [...CODING_AGENT_PROVIDERS]),
        ),
      );

    return CODING_AGENT_PROVIDERS.filter((provider) =>
      settingsAllowRole(
        rows.find((row) => row.integrationType === provider),
        provider,
        context.role,
      ),
    );
  }

  /**
   * Check if user can use (view, list, create tasks) a specific integration.
   * For org-level integrations: user's role must be in allowedRoles.
   * Missing coding-agent settings inherit the schema default (admin/owner).
   * Other integrations still allow all org members when no settings row exists.
   */
  async canUseIntegration(
    context: PermissionContext,
    integrationType: IntegrationTypeValue,
  ): Promise<boolean> {
    if (!this.hasPermission(context, Permission.INTEGRATION_VIEW)) {
      return false;
    }

    const [integrationSettings] = await this.drizzle.db
      .select()
      .from(organizationIntegrationSettings)
      .where(
        and(
          eq(organizationIntegrationSettings.organizationId, context.organizationId),
          eq(organizationIntegrationSettings.integrationType, integrationType),
        ),
      )
      .limit(1);

    return settingsAllowRole(integrationSettings, integrationType, context.role);
  }

  /**
   * Check if user can manage a specific integration type.
   */
  async canManageIntegration(
    context: PermissionContext,
    integrationType: IntegrationTypeValue,
    action: 'connect' | 'disconnect' | 'configure' | 'view',
  ): Promise<boolean> {
    // Map action to permission
    const permissionMap: Record<string, PermissionValue> = {
      connect: Permission.INTEGRATION_CONNECT,
      disconnect: Permission.INTEGRATION_DISCONNECT,
      configure: Permission.INTEGRATION_CONFIGURE,
      view: Permission.INTEGRATION_VIEW,
    };

    const permission = permissionMap[action];
    if (!permission) return false;

    // Check role-based permission first
    if (!this.hasPermission(context, permission)) {
      return false;
    }

    const [integrationSettings] = await this.drizzle.db
      .select()
      .from(organizationIntegrationSettings)
      .where(
        and(
          eq(organizationIntegrationSettings.organizationId, context.organizationId),
          eq(organizationIntegrationSettings.integrationType, integrationType),
        ),
      )
      .limit(1);

    // A disabled integration must remain reconnectable by users who have the
    // integration:connect permission. Otherwise disconnecting (or a failed
    // setup that leaves a disabled row behind) permanently locks out admins.
    if (integrationSettings && !integrationSettings.enabled) {
      return action === 'view' || action === 'connect';
    }

    // Check allowedRoles for manage actions: user's role must be in the list
    if (integrationSettings?.allowedRoles?.length && action !== 'view') {
      if (!integrationSettings.allowedRoles.includes(context.role)) {
        return false;
      }
    }

    return true;
  }

  /**
   * Get or create organization settings.
   */
  async getOrCreateOrgSettings(organizationId: string) {
    const [existing] = await this.drizzle.db
      .select()
      .from(organizationSettings)
      .where(eq(organizationSettings.organizationId, organizationId))
      .limit(1);

    if (existing) return existing;

    // Create default settings
    const [created] = await this.drizzle.db
      .insert(organizationSettings)
      .values({ organizationId })
      .returning();

    return created;
  }

  /**
   * Update organization settings.
   */
  async updateOrgSettings(
    organizationId: string,
    updates: {
      displayName?: string;
      timezone?: string;
      allowMemberInvites?: boolean;
      requireAdminApproval?: boolean;
    },
  ) {
    const [updated] = await this.drizzle.db
      .update(organizationSettings)
      .set(updates)
      .where(eq(organizationSettings.organizationId, organizationId))
      .returning();

    return updated;
  }

  /**
   * Get integration settings for an organization.
   */
  async getIntegrationSettings(organizationId: string, integrationType?: IntegrationTypeValue) {
    if (integrationType) {
      const [settings] = await this.drizzle.db
        .select()
        .from(organizationIntegrationSettings)
        .where(
          and(
            eq(organizationIntegrationSettings.organizationId, organizationId),
            eq(organizationIntegrationSettings.integrationType, integrationType),
          ),
        )
        .limit(1);
      return settings;
    }

    return this.drizzle.db
      .select()
      .from(organizationIntegrationSettings)
      .where(eq(organizationIntegrationSettings.organizationId, organizationId));
  }

  /**
   * Update integration settings.
   */
  async upsertIntegrationSettings(
    organizationId: string,
    integrationType: IntegrationTypeValue,
    updates: {
      enabled?: boolean;
      allowedRoles?: string[];
      config?: Record<string, unknown>;
      installedBy?: string;
    },
  ) {
    const existing = await this.getIntegrationSettings(organizationId, integrationType);

    if (existing) {
      const [updated] = await this.drizzle.db
        .update(organizationIntegrationSettings)
        .set({
          ...updates,
          installedAt: updates.installedBy ? new Date() : undefined,
        })
        .where(
          and(
            eq(organizationIntegrationSettings.organizationId, organizationId),
            eq(organizationIntegrationSettings.integrationType, integrationType),
          ),
        )
        .returning();
      return updated;
    }

    const [created] = await this.drizzle.db
      .insert(organizationIntegrationSettings)
      .values({
        organizationId,
        integrationType,
        ...updates,
        installedAt: updates.installedBy ? new Date() : undefined,
      })
      .returning();

    return created;
  }

  /**
   * Log an activity.
   */
  async logActivity(context: PermissionContext, entry: ActivityLogEntry): Promise<void> {
    await this.drizzle.db.insert(organizationActivityLog).values({
      organizationId: context.organizationId,
      actorId: context.userId,
      action: entry.action,
      resourceType: entry.resourceType,
      resourceId: entry.resourceId,
      metadata: entry.metadata ?? {},
      ipAddress: entry.ipAddress,
      userAgent: entry.userAgent,
    });
  }

  /**
   * Get activity log for an organization.
   */
  async getActivityLog(
    organizationId: string,
    options?: {
      limit?: number;
      offset?: number;
      resourceType?: string;
    },
  ) {
    const whereCondition = options?.resourceType
      ? and(
          eq(organizationActivityLog.organizationId, organizationId),
          eq(organizationActivityLog.resourceType, options.resourceType),
        )
      : eq(organizationActivityLog.organizationId, organizationId);

    return this.drizzle.db
      .select()
      .from(organizationActivityLog)
      .where(whereCondition)
      .orderBy(desc(organizationActivityLog.createdAt))
      .limit(options?.limit ?? 50)
      .offset(options?.offset ?? 0);
  }
}

function settingsAllowRole(
  settings: { enabled: boolean; allowedRoles: string[] | null } | undefined,
  integrationType: IntegrationTypeValue,
  role: RoleValue,
): boolean {
  if (!settings) {
    if (isRestrictedCodingAgent(integrationType)) {
      return DEFAULT_INTEGRATION_ALLOWED_ROLES.includes(role);
    }
    // Older integrations: allow all org members when no settings row exists.
    return true;
  }

  // Integration disabled: deny use
  if (!settings.enabled) return false;

  // Check allowedRoles: user's role must be in the list
  const allowedRoles = settings.allowedRoles ?? [];
  if (allowedRoles.length === 0) return true;
  return allowedRoles.includes(role);
}

function isRestrictedCodingAgent(integrationType: IntegrationTypeValue): boolean {
  return (CODING_AGENT_PROVIDERS as readonly string[]).includes(integrationType);
}
