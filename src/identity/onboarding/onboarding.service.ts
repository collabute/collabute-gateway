import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { WorkOS } from '@workos-inc/node';
import { DrizzleService } from '@/database/drizzle.service';
import { ConfigService } from '@/core/config/config.service';
import { UserActionService } from '@/intelligence/context-graph/services/user-action.service';
import { JITProvisioningService } from '@/identity/session/services/jit-provisioning.service';
import { ReferralService } from '@/commerce/referral/referral.service';
import { AffiliatesService } from '@/commerce/affiliates/affiliates.service';
import { PosthogAnalyticsService } from '@/intelligence/ai';
import { GATEWAY_ANALYTICS_EVENTS } from '@/intelligence/analytics/collabute-analytics';
import { user, organization, member, createId } from '@/database/schema';
import { EmailDomainService } from '@/identity/auth/email-domain.service';
import { eq, and, sql } from 'drizzle-orm';
import { CompleteOnboardingDto } from './dto/complete-onboarding.dto';
import type { CompletePersonalOnboardingDto } from './dto/complete-personal-onboarding.dto';
import { ResendAudienceService } from '@/integrations/resend/resend-audience.service';

export interface OnboardingUserInfo {
  email: string;
  name: string | null;
  image: string | null;
}

export interface OnboardingResult {
  success: boolean;
  user: {
    id: string;
    name: string;
    email: string;
  };
  organization: {
    id: string;
    name: string;
    slug: string;
  };
}

@Injectable()
export class OnboardingService {
  private readonly logger = new Logger(OnboardingService.name);
  private readonly workos: WorkOS;

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly configService: ConfigService,
    private readonly userActionService: UserActionService,
    private readonly jitProvisioning: JITProvisioningService,
    private readonly referralService: ReferralService,
    private readonly affiliatesService: AffiliatesService,
    private readonly posthogAnalytics: PosthogAnalyticsService,
    private readonly emailDomainService: EmailDomainService,
    private readonly resendAudience: ResendAudienceService,
  ) {
    this.workos = new WorkOS(this.configService.get('WORKOS_API_KEY'));
  }

  async completeOnboarding(
    userId: string,
    organizationId: string | null,
    dto: CompleteOnboardingDto,
    userInfo: OnboardingUserInfo,
  ): Promise<OnboardingResult> {
    const { name, companyName, role } = dto;

    let orgId = organizationId;
    let resolvedUserId: string;
    // Affiliates earn on workspaces their link created, not on teams someone joins.
    let joinedExistingOrganization = false;

    if (!orgId) {
      const provisioned = await this.jitProvisioning.provisionUser(
        userId,
        userInfo.email,
        userInfo.name,
        userInfo.image,
        undefined,
      );
      resolvedUserId = provisioned.id;
      const domain = this.getAutoJoinableDomain(userInfo.email);
      const existingOrgId = domain ? await this.findOrganizationByDomain(domain) : null;
      if (existingOrgId) {
        orgId = await this.addUserToExistingOrganization(userId, resolvedUserId, existingOrgId);
        joinedExistingOrganization = true;
      } else {
        orgId = await this.createOrganizationForUser(
          userId,
          resolvedUserId,
          companyName,
          userInfo.email,
        );
      }
    } else {
      const resolved = await this.jitProvisioning.resolveUserId(userId);
      resolvedUserId = resolved ?? userId;
      await this.drizzle.db
        .update(organization)
        .set({ name: companyName, onboardingCompleted: true })
        .where(eq(organization.id, orgId));
    }

    this.logger.log(`Completing onboarding for user ${userId} in org ${orgId}`);

    const [updatedUser] = await this.drizzle.db
      .update(user)
      .set({ name, jobTitle: role })
      .where(eq(user.id, resolvedUserId))
      .returning({ id: user.id, name: user.name, email: user.email });

    if (!updatedUser) {
      throw new NotFoundException(`User ${userId} not found`);
    }

    // Get org data for response
    const [orgData] = await this.drizzle.db
      .select({ id: organization.id, name: organization.name, slug: organization.slug })
      .from(organization)
      .where(eq(organization.id, orgId))
      .limit(1);

    if (!orgData) {
      throw new NotFoundException(`Organization ${orgId} not found`);
    }

    await this.syncResendUser(updatedUser.email, updatedUser.name, 'onboarding');

    // Create context graph nodes.
    await this.userActionService.ensureOrganizationNode(orgData.id, orgData.name, orgData.slug);
    await this.userActionService.ensureUserNode(userId, updatedUser.email, updatedUser.name, orgId);

    // Process referral reward if referred via code
    if (dto.referralCode) {
      try {
        await this.referralService.trackReferralSignup(dto.referralCode, resolvedUserId);
        await this.referralService.completeOnboardingReward(resolvedUserId, orgId);
        this.logger.log(`Referral reward processed for code ${dto.referralCode}`);
      } catch (error) {
        this.logger.warn(`Referral processing failed for code ${dto.referralCode}: ${error}`);
      }
    }

    if (dto.affiliateCode && !joinedExistingOrganization) {
      try {
        await this.affiliatesService.attributeSignup({
          code: dto.affiliateCode,
          organizationId: orgId,
          userId: resolvedUserId,
          email: updatedUser.email,
        });
      } catch (error) {
        this.logger.warn(`Affiliate attribution failed for code ${dto.affiliateCode}: ${error}`);
      }
    }

    this.logger.log(`Onboarding completed for user ${userId}`);
    this.posthogAnalytics.capture({
      event: GATEWAY_ANALYTICS_EVENTS.SIGNUP_COMPLETED_PROFILE,
      distinctId: updatedUser.id,
      groups: { organization: orgData.id },
      properties: {
        userId: updatedUser.id,
        organizationId: orgData.id,
        email: updatedUser.email,
        name: updatedUser.name ?? name,
      },
    });

    return {
      success: true,
      user: {
        id: updatedUser.id,
        name: updatedUser.name ?? name,
        email: updatedUser.email,
      },
      organization: {
        id: orgData.id,
        name: orgData.name,
        slug: orgData.slug,
      },
    };
  }

  /** Complete personal profile for invited users (name + job title only) */
  async completePersonalOnboarding(
    userId: string,
    organizationId: string,
    dto: CompletePersonalOnboardingDto,
  ): Promise<{ success: boolean }> {
    const { name, role } = dto;

    const resolved = await this.jitProvisioning.resolveUserId(userId);
    const resolvedUserId = resolved ?? userId;

    const [updatedUser] = await this.drizzle.db
      .update(user)
      .set({ name, jobTitle: role })
      .where(eq(user.id, resolvedUserId))
      .returning({ id: user.id, email: user.email, name: user.name });

    if (!updatedUser) {
      throw new NotFoundException(`User ${userId} not found`);
    }

    // Ensure context graph user node with org relationship.
    const [orgData] = await this.drizzle.db
      .select({ id: organization.id, name: organization.name, slug: organization.slug })
      .from(organization)
      .where(eq(organization.id, organizationId))
      .limit(1);

    if (orgData) {
      await this.userActionService.ensureOrganizationNode(orgData.id, orgData.name, orgData.slug);
    }
    await this.syncResendUser(updatedUser.email, updatedUser.name, 'onboarding');
    await this.userActionService.ensureUserNode(
      userId,
      updatedUser.email,
      updatedUser.name,
      organizationId,
    );

    this.logger.log(`Personal onboarding completed for user ${userId}`);
    this.posthogAnalytics.capture({
      event: GATEWAY_ANALYTICS_EVENTS.SIGNUP_COMPLETED_PROFILE,
      distinctId: updatedUser.id,
      groups: { organization: organizationId },
      properties: {
        userId: updatedUser.id,
        organizationId,
        email: updatedUser.email,
        name: updatedUser.name ?? name,
      },
    });

    return { success: true };
  }

  /**
   * When user has no org memberships, try to add them to an org matching their email domain.
   * Returns orgId if found and added, null otherwise.
   */
  async tryAddUserToOrgByDomain(
    workosUserId: string,
    userInfo: OnboardingUserInfo,
  ): Promise<{ organizationId: string; organizationName: string } | null> {
    // Policy: if user already has any active membership, keep current org assignment unchanged.
    const memberships = await this.workos.userManagement.listOrganizationMemberships({
      userId: workosUserId,
      statuses: ['active'],
    });
    const allMemberships = await memberships.autoPagination();
    if (allMemberships.length >= 1) {
      return {
        organizationId: allMemberships[0].organizationId,
        organizationName: allMemberships[0].organizationName ?? 'Organization',
      };
    }

    // Only private/company domains are eligible for automatic org reuse.
    // Public mailbox providers must never cause unrelated users to converge.
    const domain = this.getAutoJoinableDomain(userInfo.email);
    if (!domain) return null;

    const organizationId = await this.findOrganizationByDomain(domain);
    if (!organizationId) return null;

    const provisioned = await this.jitProvisioning.provisionUser(
      workosUserId,
      userInfo.email,
      userInfo.name,
      userInfo.image,
      undefined,
    );

    await this.addUserToExistingOrganization(workosUserId, provisioned.id, organizationId);

    const [org] = await this.drizzle.db
      .select({ name: organization.name })
      .from(organization)
      .where(eq(organization.id, organizationId))
      .limit(1);

    return {
      organizationId,
      organizationName: org?.name ?? 'Organization',
    };
  }

  private extractEmailDomain(email: string): string | null {
    const normalized = email.trim().toLowerCase();
    const atIndex = normalized.lastIndexOf('@');
    if (atIndex <= 0 || atIndex === normalized.length - 1) return null;
    return normalized.slice(atIndex + 1);
  }

  private getAutoJoinableDomain(email: string): string | null {
    const domain = this.extractEmailDomain(email);
    if (!domain) return null;
    if (this.emailDomainService.isBlockedDomain(email)) {
      return null;
    }
    return domain;
  }

  private async findOrganizationByDomain(domain: string): Promise<string | null> {
    const normalized = domain.toLowerCase();
    const [row] = await this.drizzle.db
      .select({ id: organization.id })
      .from(organization)
      .where(
        and(
          sql`${organization.primaryDomain} IS NOT NULL`,
          sql`LOWER(${organization.primaryDomain}) = ${normalized}`,
        ),
      )
      .limit(1);
    return row?.id ?? null;
  }

  /**
   * Add user to existing org (WorkOS + local). Used when user's email domain matches org.
   */
  private async addUserToExistingOrganization(
    workosUserId: string,
    resolvedUserId: string,
    organizationId: string,
  ): Promise<string> {
    await this.workos.userManagement.createOrganizationMembership({
      userId: workosUserId,
      organizationId,
      roleSlug: 'member',
    });
    this.logger.log(`Added user ${workosUserId} to existing org ${organizationId} (domain match)`);

    await this.drizzle.db.insert(member).values({
      userId: resolvedUserId,
      organizationId,
      role: 'member',
    });

    return organizationId;
  }

  /**
   * Create org in WorkOS + local DB, add user as owner member.
   * workosUserId: for WorkOS API; resolvedUserId: for local member (FK to user table).
   */
  private async createOrganizationForUser(
    workosUserId: string,
    resolvedUserId: string,
    companyName: string,
    creatorEmail: string,
  ): Promise<string> {
    const baseSlug = companyName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .substring(0, 43);
    const slug = `${baseSlug}-${createId().slice(0, 6)}`;
    const primaryDomain = this.getAutoJoinableDomain(creatorEmail);

    const workosOrg = await this.workos.organizations.createOrganization({ name: companyName });
    this.logger.log(`Created WorkOS org ${workosOrg.id} (${companyName})`);

    await this.workos.userManagement.createOrganizationMembership({
      userId: workosUserId,
      organizationId: workosOrg.id,
      roleSlug: 'owner',
    });
    this.logger.log(`Created WorkOS membership for user ${workosUserId} in org ${workosOrg.id}`);

    await this.drizzle.db.insert(organization).values({
      id: workosOrg.id,
      name: companyName,
      slug,
      onboardingCompleted: true,
      primaryDomain: primaryDomain ?? undefined,
    });

    await this.drizzle.db.insert(member).values({
      userId: resolvedUserId,
      organizationId: workosOrg.id,
      role: 'owner',
    });

    return workosOrg.id;
  }

  /** Skip onboarding - allows app access but marks onboarding as skipped */
  async skipOnboarding(
    userId: string,
    organizationId: string | null,
    userInfo: OnboardingUserInfo,
  ): Promise<{ success: boolean }> {
    if (!organizationId) {
      const provisioned = await this.jitProvisioning.provisionUser(
        userId,
        userInfo.email,
        userInfo.name,
        userInfo.image,
        undefined,
      );

      // Before creating a default org, try to resolve an existing org by membership/domain.
      const domainMatch = await this.tryAddUserToOrgByDomain(userId, userInfo);
      const resolvedOrganizationId =
        domainMatch?.organizationId ??
        (await this.createOrganizationForUser(
          userId,
          provisioned.id,
          'My Organization',
          userInfo.email,
        ));

      // Mark as completed so they can access the app
      await this.drizzle.db
        .update(organization)
        .set({ onboardingCompleted: true })
        .where(eq(organization.id, resolvedOrganizationId));

      this.logger.log(
        domainMatch
          ? `Onboarding skipped for user ${userId}, reused org ${resolvedOrganizationId}`
          : `Onboarding skipped for user ${userId}, created default org`,
      );
      return { success: true };
    }

    // Mark org onboarding as completed so user can access the app
    await this.drizzle.db
      .update(organization)
      .set({ onboardingCompleted: true })
      .where(eq(organization.id, organizationId));

    this.logger.log(`Onboarding skipped for user ${userId} in org ${organizationId}`);
    return { success: true };
  }

  private async syncResendUser(
    email: string,
    name: string | null,
    source: 'onboarding',
  ): Promise<void> {
    try {
      await this.resendAudience.syncUser({ email, name, source });
    } catch (error) {
      this.logger.warn(`Resend audience sync failed for ${email}: ${error}`);
    }
  }
}
