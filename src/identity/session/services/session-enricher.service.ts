import { Injectable, Logger } from '@nestjs/common';
import { DrizzleService } from '@/database/drizzle.service';
import { users, member, slackIdentities, organization } from '@/database/schema';
import { eq } from 'drizzle-orm';
import type { ISessionEnricher } from '../interfaces/session-validator.interface';
import type { SessionUser, RequestUser } from '../types';
import { JITProvisioningService } from './jit-provisioning.service';
import { getPermissionsForRole, RoleValue } from '@/identity/permissions/permissions.constants';

@Injectable()
export class SessionEnricherService implements ISessionEnricher {
  private readonly logger = new Logger(SessionEnricherService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly jitProvisioning: JITProvisioningService,
  ) {}

  async enrichUser(sessionUser: SessionUser): Promise<RequestUser | null> {
    try {
      // Try database enrichment first
      const enrichedFromDb = await this.enrichFromDatabase(sessionUser);
      if (enrichedFromDb) {
        return enrichedFromDb;
      }

      // User not found - try JIT provisioning
      this.logger.debug(`User ${sessionUser.id} not in DB, attempting JIT provisioning`);
      const provisioned = await this.jitProvisioning.provisionUser(
        sessionUser.id,
        sessionUser.email,
        sessionUser.name,
        sessionUser.image,
        sessionUser.organizationId,
      );

      // Try enrichment again after provisioning
      const enrichedAfterJIT = await this.enrichFromDatabase(sessionUser);
      if (enrichedAfterJIT) {
        this.logger.log(`JIT provisioning successful for user ${sessionUser.id}`);
        return enrichedAfterJIT;
      }

      // Fallback: Return basic user info using provisioned data
      this.logger.debug(`Using fallback enrichment for user ${sessionUser.id}`);
      return this.createFallbackUserFromProvisioned(sessionUser, provisioned);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(`Failed to enrich user, using fallback: ${errorMessage}`);
      return this.createFallbackUser(sessionUser);
    }
  }

  private async enrichFromDatabase(sessionUser: SessionUser): Promise<RequestUser | null> {
    try {
      let resolvedUserId = sessionUser.id;
      const resolved = await this.jitProvisioning.resolveUserId(sessionUser.id);
      if (resolved) resolvedUserId = resolved;

      const [userWithRelations] = await this.drizzle.db
        .select({
          user: users,
          slackIdentity: slackIdentities,
        })
        .from(users)
        .leftJoin(slackIdentities, eq(users.id, slackIdentities.userId))
        .where(eq(users.id, resolvedUserId))
        .limit(1);

      if (!userWithRelations?.user) {
        this.logger.debug(`User ${sessionUser.id} not found in database`);
        return null;
      }

      const [membership] = await this.drizzle.db
        .select()
        .from(member)
        .where(eq(member.userId, resolvedUserId))
        .limit(1);

      let organizationName: string | null = null;
      if (membership?.organizationId) {
        const [org] = await this.drizzle.db
          .select({ name: organization.name })
          .from(organization)
          .where(eq(organization.id, membership.organizationId))
          .limit(1);
        organizationName = org?.name ?? null;
      }

      // Get effective permissions based on role
      const role = (membership?.role ?? 'member') as RoleValue;
      const permissions = getPermissionsForRole(role);

      return {
        ...userWithRelations.user,
        session: {
          id: sessionUser.id,
          userId: sessionUser.id,
          token: '',
          expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
          createdAt: new Date(),
          updatedAt: new Date(),
          ipAddress: null,
          userAgent: null,
          activeOrganizationId: membership?.organizationId ?? null,
        },
        activeOrganizationId: membership?.organizationId ?? null,
        organizationName,
        membership: membership ?? null,
        permissions,
        slackIdentity: userWithRelations.slackIdentity ?? null,
      };
    } catch (error) {
      // Database error (table doesn't exist, connection issue, etc.)
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      this.logger.debug(`Database enrichment failed: ${errorMessage}`);
      return null;
    }
  }

  /**
   * Create a minimal RequestUser from SessionUser when database is unavailable
   */
  private createFallbackUser(sessionUser: SessionUser): RequestUser {
    const now = new Date();
    const organizationId = sessionUser.organizationId ?? null;
    const role: RoleValue = 'member';
    const permissions = getPermissionsForRole(role);

    return {
      id: sessionUser.id,
      email: sessionUser.email,
      name: sessionUser.name,
      jobTitle: null,
      image: sessionUser.image,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
      session: {
        id: sessionUser.id,
        userId: sessionUser.id,
        token: '',
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        createdAt: now,
        updatedAt: now,
        ipAddress: null,
        userAgent: null,
        activeOrganizationId: organizationId,
      },
      activeOrganizationId: organizationId,
      membership: organizationId
        ? {
            id: sessionUser.id,
            organizationId,
            userId: sessionUser.id,
            role,
            createdAt: now,
          }
        : null,
      permissions,
      slackIdentity: null,
    };
  }

  /**
   * Create RequestUser from provisioned data when DB re-read fails
   */
  private createFallbackUserFromProvisioned(
    sessionUser: SessionUser,
    provisioned: {
      id: string;
      email: string;
      name: string | null;
      organizationId: string | null;
      membership: {
        id: string;
        organizationId: string;
        userId: string;
        role: string;
        createdAt: Date;
      } | null;
    },
  ): RequestUser {
    const now = new Date();
    const role = (provisioned.membership?.role ?? 'member') as RoleValue;
    const permissions = getPermissionsForRole(role);

    return {
      id: provisioned.id,
      email: provisioned.email,
      name: provisioned.name,
      jobTitle: null,
      image: sessionUser.image,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
      session: {
        id: sessionUser.id,
        userId: sessionUser.id,
        token: '',
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        createdAt: now,
        updatedAt: now,
        ipAddress: null,
        userAgent: null,
        activeOrganizationId: provisioned.organizationId,
      },
      activeOrganizationId: provisioned.organizationId,
      membership: provisioned.membership,
      permissions,
      slackIdentity: null,
    };
  }
}
