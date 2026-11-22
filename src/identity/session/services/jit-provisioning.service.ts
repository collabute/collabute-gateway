import { Injectable, Logger } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import { user, organization, member, account, invitation, createId } from '@/database/schema';
import { isUniqueViolation } from '@/database/pg-error.util';
import { eq, and } from 'drizzle-orm';
import { ResendAudienceService } from '@/integrations/resend/resend-audience.service';
import { recordAutomationEvent } from '@/core/email/composer/automation-events';

interface WorkOSOrganization {
  id: string;
  name: string;
  slug?: string;
}

interface WorkOSOrganizationMembership {
  id: string;
  user_id: string;
  organization_id: string;
  role: { slug: string };
  status: string;
}

/**
 * The token is still valid but its WorkOS user is gone (the account was
 * deleted). The request must not recreate the user.
 */
export class DeletedWorkosUserError extends Error {
  constructor(userId: string) {
    super(`WorkOS user ${userId} no longer exists`);
    this.name = 'DeletedWorkosUserError';
  }
}

interface ProvisionedUser {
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
}

/**
 * Just-In-Time (JIT) Provisioning Service
 *
 * Automatically creates users, organizations, and memberships in the local database
 * when they exist in WorkOS but not locally.
 */
@Injectable()
export class JITProvisioningService {
  private readonly logger = new Logger(JITProvisioningService.name);
  private readonly apiKey: string;

  constructor(
    private readonly configService: ConfigService,
    private readonly drizzle: DrizzleService,
    private readonly resendAudience: ResendAudienceService,
    private readonly moduleRef: ModuleRef,
  ) {
    this.apiKey = this.configService.get('WORKOS_API_KEY');
  }

  private readonly WORKOS_PROVIDER_ID = 'workos';

  /**
   * Resolve WorkOS user id to our internal user id. When user exists by email with different id,
   * we create an account link and return the existing user's id.
   */
  async resolveUserId(workosUserId: string): Promise<string | null> {
    const [byId] = await this.drizzle.db
      .select({ id: user.id })
      .from(user)
      .where(eq(user.id, workosUserId))
      .limit(1);
    if (byId) return byId.id;

    const [byAccount] = await this.drizzle.db
      .select({ userId: account.userId })
      .from(account)
      .where(
        and(eq(account.providerId, this.WORKOS_PROVIDER_ID), eq(account.accountId, workosUserId)),
      )
      .limit(1);
    if (byAccount) return byAccount.userId;

    return null;
  }

  /**
   * Provision a user and their organization membership if they don't exist locally
   */
  async provisionUser(
    userId: string,
    email: string,
    name: string | null,
    image: string | null,
    organizationId?: string,
  ): Promise<ProvisionedUser> {
    this.logger.debug(`JIT provisioning check for user ${userId}`);

    const resolvedUserId = await this.ensureUserExists(userId, email, name, image);

    let membershipRecord = null;
    if (organizationId) {
      await this.ensureOrganizationExists(organizationId);
      membershipRecord = await this.ensureMembershipExists(resolvedUserId, organizationId, userId);
      await this.markPendingInvitationsAccepted(organizationId, email);
    }

    return {
      id: resolvedUserId,
      email,
      name,
      organizationId: organizationId ?? null,
      membership: membershipRecord,
    };
  }

  /**
   * Ensure user exists in local database. Returns resolved user id (our internal id).
   * Handles duplicate email: when user exists by email with different id, creates account link.
   */
  private async ensureUserExists(
    userId: string,
    email: string,
    name: string | null,
    image: string | null,
  ): Promise<string> {
    const [existingById] = await this.drizzle.db
      .select({ id: user.id, image: user.image })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1);

    if (existingById) {
      await this.syncExistingUserImage(existingById.id, existingById.image, image);
      return existingById.id;
    }

    const [existingByEmail] = await this.drizzle.db
      .select({ id: user.id, image: user.image })
      .from(user)
      .where(eq(user.email, email))
      .limit(1);

    if (existingByEmail) {
      this.logger.log(`JIT: User exists by email (${email}), linking WorkOS id ${userId}`);
      await this.syncExistingUserImage(existingByEmail.id, existingByEmail.image, image);
      await this.linkWorkosAccount(userId, existingByEmail.id);
      return existingByEmail.id;
    }

    if (await this.isWorkosUserDeleted(userId)) {
      throw new DeletedWorkosUserError(userId);
    }

    try {
      this.logger.log(`JIT: Creating user ${userId} (${email})`);
      await this.drizzle.db.insert(user).values({
        id: userId,
        email,
        name,
        image,
        emailVerified: true,
      });
      await this.syncResendUser(email, name, 'jit_provisioning');
      await this.notifyNewRegistration(userId, email, name);
      await recordAutomationEvent(
        this.drizzle.db,
        { name: 'user.signed_up', userId, dedupeKey: `user.signed_up:${userId}` },
        this.logger,
      );
      return userId;
    } catch (error) {
      // 23505 = unique_violation. User table unique constraints: email, referral_code.
      // We only provide email; referral_code uses default. So 23505 => duplicate email.
      if (isUniqueViolation(error)) {
        const [existing] = await this.drizzle.db
          .select({ id: user.id, image: user.image })
          .from(user)
          .where(eq(user.email, email))
          .limit(1);
        if (existing) {
          this.logger.log(`JIT: Duplicate email on insert, linking WorkOS id ${userId}`);
          await this.syncExistingUserImage(existing.id, existing.image, image);
          await this.linkWorkosAccount(userId, existing.id);
          return existing.id;
        }
      }
      throw error;
    }
  }

  private async syncExistingUserImage(
    userId: string,
    currentImage: string | null,
    workosImage: string | null,
  ): Promise<void> {
    // Some valid WorkOS session paths do not carry a profile-picture claim.
    // Treat that as incomplete session data, not as an instruction to erase a
    // previously synchronized image. Authoritative non-null WorkOS images can
    // still refresh a stale local URL.
    if (!workosImage || currentImage === workosImage) return;

    await this.drizzle.db.update(user).set({ image: workosImage }).where(eq(user.id, userId));
  }

  private async syncResendUser(
    email: string,
    name: string | null,
    source: 'jit_provisioning' | 'onboarding' | 'backfill',
  ): Promise<void> {
    try {
      await this.resendAudience.syncUser({ email, name, source });
    } catch (error) {
      this.logger.warn(`Resend audience sync failed for ${email}: ${error}`);
    }
  }

  private async notifyNewRegistration(
    userId: string,
    email: string,
    name: string | null,
  ): Promise<void> {
    try {
      // Loaded on demand. A static EmailModule import here cycles through
      // Inngest and leaves SessionModule undefined while Nest is booting.
      const { EmailService } = await import('../../../core/email/email.service');
      const emailService = this.moduleRef.get(EmailService, { strict: false });
      await emailService.notifyNewRegistration({
        userId,
        email,
        name,
        notifyEmail: this.configService.get('SIGNUP_NOTIFY_EMAIL'),
      });
      await emailService.startFounderOutreach(userId);
    } catch (error) {
      this.logger.warn(`Signup notification failed for ${email}: ${error}`);
    }
  }

  private async linkWorkosAccount(workosUserId: string, ourUserId: string): Promise<void> {
    const [existing] = await this.drizzle.db
      .select({ id: account.id })
      .from(account)
      .where(
        and(eq(account.providerId, this.WORKOS_PROVIDER_ID), eq(account.accountId, workosUserId)),
      )
      .limit(1);

    if (!existing) {
      await this.drizzle.db.insert(account).values({
        id: createId(),
        accountId: workosUserId,
        providerId: this.WORKOS_PROVIDER_ID,
        userId: ourUserId,
      });
    }
  }

  /**
   * Ensure organization exists in local database
   * Fetches org details from WorkOS if not found locally
   */
  private async ensureOrganizationExists(organizationId: string): Promise<void> {
    const [existingOrg] = await this.drizzle.db
      .select({ id: organization.id })
      .from(organization)
      .where(eq(organization.id, organizationId))
      .limit(1);

    if (!existingOrg) {
      // Fetch org details from WorkOS
      const workosOrg = await this.fetchOrganizationFromWorkOS(organizationId);

      if (workosOrg) {
        this.logger.log(`JIT: Creating organization ${organizationId} (${workosOrg.name})`);
        const slug = workosOrg.slug || this.generateSlug(workosOrg.name);

        await this.drizzle.db.insert(organization).values({
          id: organizationId,
          name: workosOrg.name,
          slug,
        });
      } else {
        // If we can't fetch from WorkOS, create a placeholder
        this.logger.warn(`JIT: Creating placeholder organization ${organizationId}`);
        await this.drizzle.db.insert(organization).values({
          id: organizationId,
          name: 'Unknown Organization',
          slug: `org-${organizationId.substring(0, 8)}`,
        });
      }
    }
  }

  /**
   * Ensure membership exists between user and organization.
   * Uses resolvedUserId for local DB; workosUserId for WorkOS API (role fetch).
   */
  private async ensureMembershipExists(
    resolvedUserId: string,
    organizationId: string,
    workosUserId: string,
  ): Promise<{
    id: string;
    organizationId: string;
    userId: string;
    role: string;
    createdAt: Date;
  }> {
    const [existingMembership] = await this.drizzle.db
      .select()
      .from(member)
      .where(and(eq(member.userId, resolvedUserId), eq(member.organizationId, organizationId)))
      .limit(1);

    if (existingMembership) {
      return existingMembership;
    }

    const role = await this.fetchMembershipRoleFromWorkOS(workosUserId, organizationId);

    this.logger.log(`JIT: Creating membership for user ${resolvedUserId} in org ${organizationId}`);
    const [newMembership] = await this.drizzle.db
      .insert(member)
      .values({
        userId: resolvedUserId,
        organizationId,
        role: role ?? 'member',
      })
      .returning();

    return newMembership;
  }

  private async markPendingInvitationsAccepted(
    organizationId: string,
    email: string,
  ): Promise<void> {
    await this.drizzle.db
      .update(invitation)
      .set({ status: 'accepted' })
      .where(
        and(
          eq(invitation.organizationId, organizationId),
          eq(invitation.email, email),
          eq(invitation.status, 'pending'),
        ),
      );
  }

  /**
   * Access tokens outlive a deleted WorkOS user by a few minutes. Only a 404
   * counts as deleted, so a WorkOS outage never blocks a real sign-up.
   */
  private async isWorkosUserDeleted(userId: string): Promise<boolean> {
    try {
      const response = await fetch(`https://api.workos.com/user_management/users/${userId}`, {
        headers: { Authorization: `Bearer ${this.apiKey}` },
      });
      return response.status === 404;
    } catch (error) {
      this.logger.debug(`Error checking WorkOS user ${userId}: ${error}`);
      return false;
    }
  }

  /**
   * Fetch organization details from WorkOS
   */
  private async fetchOrganizationFromWorkOS(
    organizationId: string,
  ): Promise<WorkOSOrganization | null> {
    try {
      const response = await fetch(`https://api.workos.com/organizations/${organizationId}`, {
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
        },
      });

      if (!response.ok) {
        this.logger.debug(`Failed to fetch org from WorkOS: ${response.status}`);
        return null;
      }

      return (await response.json()) as WorkOSOrganization;
    } catch (error) {
      this.logger.debug(`Error fetching org from WorkOS: ${error}`);
      return null;
    }
  }

  /**
   * Fetch membership role from WorkOS
   */
  private async fetchMembershipRoleFromWorkOS(
    userId: string,
    organizationId: string,
  ): Promise<string | null> {
    try {
      const response = await fetch(
        `https://api.workos.com/user_management/organization_memberships?user_id=${userId}&organization_id=${organizationId}&limit=1`,
        {
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
          },
        },
      );

      if (!response.ok) {
        return null;
      }

      const data = (await response.json()) as { data: WorkOSOrganizationMembership[] };

      if (data.data.length > 0) {
        return data.data[0].role?.slug ?? 'member';
      }

      return null;
    } catch (error) {
      this.logger.debug(`Error fetching membership from WorkOS: ${error}`);
      return null;
    }
  }

  /**
   * Generate a URL-safe slug from organization name
   */
  private generateSlug(name: string): string {
    return name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .substring(0, 50);
  }
}
