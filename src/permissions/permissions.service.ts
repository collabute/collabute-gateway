import { Injectable } from '@nestjs/common';
import { eq, and, desc } from 'drizzle-orm';
import { DrizzleService } from '../database/drizzle.service';
import {
  organizationSettings,
  organizationIntegrationSettings,
  organizationActivityLog,
} from '../database/schema/organization-settings';
import {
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

    // Check org-level integration settings for additional restrictions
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

    // If no settings exist or integration is enabled, allow based on role
    if (!integrationSettings || integrationSettings.enabled) {
      return true;
    }

    // Integration is disabled, deny all actions except view
    return action === 'view';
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
