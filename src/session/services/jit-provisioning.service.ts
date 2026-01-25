import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import { user, organization, member } from '@/database/schema';
import { eq, and } from 'drizzle-orm';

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
  ) {
    this.apiKey = this.configService.get('WORKOS_API_KEY');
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

    // Provision user if needed
    await this.ensureUserExists(userId, email, name, image);

    // Provision organization and membership if we have an org ID
    let membershipRecord = null;
    if (organizationId) {
      await this.ensureOrganizationExists(organizationId);
      membershipRecord = await this.ensureMembershipExists(userId, organizationId);
    }

    return {
      id: userId,
      email,
      name,
      organizationId: organizationId ?? null,
      membership: membershipRecord,
    };
  }

  /**
   * Ensure user exists in local database
   */
  private async ensureUserExists(
    userId: string,
    email: string,
    name: string | null,
    image: string | null,
  ): Promise<void> {
    const [existingUser] = await this.drizzle.db
      .select({ id: user.id })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1);

    if (!existingUser) {
      this.logger.log(`JIT: Creating user ${userId} (${email})`);
      await this.drizzle.db.insert(user).values({
        id: userId,
        email,
        name,
        image,
        emailVerified: true,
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
   * Ensure membership exists between user and organization
   */
  private async ensureMembershipExists(
    userId: string,
    organizationId: string,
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
      .where(and(eq(member.userId, userId), eq(member.organizationId, organizationId)))
      .limit(1);

    if (existingMembership) {
      return existingMembership;
    }

    // Fetch role from WorkOS
    const role = await this.fetchMembershipRoleFromWorkOS(userId, organizationId);

    this.logger.log(`JIT: Creating membership for user ${userId} in org ${organizationId}`);
    const [newMembership] = await this.drizzle.db
      .insert(member)
      .values({
        userId,
        organizationId,
        role: role ?? 'member',
      })
      .returning();

    return newMembership;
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
