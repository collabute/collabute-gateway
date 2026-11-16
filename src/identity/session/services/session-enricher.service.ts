import { Injectable, Logger } from '@nestjs/common';
import { DrizzleService } from '@/database/drizzle.service';
import {
  users,
  member,
  slackIdentities,
  organization,
  organizationBilling,
} from '@/database/schema';
import { eq } from 'drizzle-orm';
import type { ISessionEnricher } from '../interfaces/session-validator.interface';
import type { SessionUser, RequestUser } from '../types';
import { DeletedWorkosUserError, JITProvisioningService } from './jit-provisioning.service';
import { getPermissionsForRole, RoleValue } from '@/identity/permissions/permissions.constants';
import { isPaidStatus } from '@/commerce/billing/billing-status';
import { isBillingV2Enabled } from '@/commerce/billing/billing.types';
import { PersonalBillingStore } from '@/commerce/billing/personal-billing.store';
import { computeUserEntitlement } from '@/commerce/billing/personal-entitlement';
import type { PersonalBillingSummary } from '../types';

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
      if (error instanceof DeletedWorkosUserError) {
        this.logger.log(`Rejecting token for deleted user ${sessionUser.id}`);
        return null;
      }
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

      // A user may belong to several organizations. The entitlement gate
      // (canUseAI, canRecord, …) is computed for whichever membership we
      // resolve here, so the choice MUST be deterministic and prefer an org
      // that actually unlocks the product. An unordered `LIMIT 1` returned an
      // arbitrary row in Postgres heap order and flipped whenever a membership
      // row was rewritten (e.g. a role change), which sent subscribed users in
      // multi-org accounts to billing. Fetch all memberships and pick the
      // preferred one in code.
      const membershipRows = await this.drizzle.db
        .select({
          id: member.id,
          organizationId: member.organizationId,
          userId: member.userId,
          role: member.role,
          createdAt: member.createdAt,
          billingStatus: organizationBilling.status,
          billingTier: organizationBilling.currentTier,
        })
        .from(member)
        .leftJoin(
          organizationBilling,
          eq(organizationBilling.organizationId, member.organizationId),
        )
        .where(eq(member.userId, resolvedUserId))
        .limit(MAX_MEMBERSHIPS_CONSIDERED);

      // WorkOS may issue a token with an ambient/default `org_id` when the
      // user belongs to multiple organizations. That claim is proof of
      // membership, not an explicit in-product workspace selection. Letting it
      // override the deterministic resolver can strand a subscribed user in a
      // duplicate free organization (and hide all data owned by the paid org).
      // Until Collabute exposes an explicit workspace switcher, resolve the
      // active organization by entitlement, role, and membership age.
      const preferred = pickPreferredMembership(membershipRows);
      const membership = preferred
        ? {
            id: preferred.id,
            organizationId: preferred.organizationId,
            userId: preferred.userId,
            role: preferred.role,
            createdAt: preferred.createdAt,
          }
        : null;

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
      const personalBilling = isBillingV2Enabled()
        ? await this.loadPersonalBilling(resolvedUserId)
        : undefined;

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
        captureSession: legacyCaptureSession(),
        organizationName,
        membership: membership ?? null,
        permissions,
        slackIdentity: userWithRelations.slackIdentity ?? null,
        ...(personalBilling !== undefined ? { personalBilling } : {}),
      };
    } catch (error) {
      // Database error (table doesn't exist, connection issue, etc.)
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      this.logger.debug(`Database enrichment failed: ${errorMessage}`);
      return null;
    }
  }

  /**
   * Personal plans: the user's own tier and gates. A billing read failure
   * leaves the session usable (null), since gates are enforced per request.
   */
  private async loadPersonalBilling(userId: string): Promise<PersonalBillingSummary | null> {
    try {
      const store = new PersonalBillingStore(this.drizzle);
      const [billing, usage, creditSeconds] = await Promise.all([
        store.getBilling(userId),
        store.getUsage(userId),
        store.getCreditSeconds(userId),
      ]);
      const entitlement = computeUserEntitlement({ billing, usage, creditSeconds, now: new Date() });
      return {
        billingModel: entitlement.billingModel,
        tier: entitlement.tier,
        status: entitlement.status,
        gates: entitlement.gates,
      };
    } catch (error) {
      this.logger.debug(`Personal billing unavailable for ${userId}: ${String(error)}`);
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
      captureSession: legacyCaptureSession(),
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
      captureSession: legacyCaptureSession(),
      membership: provisioned.membership,
      permissions,
      slackIdentity: null,
    };
  }
}

function legacyCaptureSession(): RequestUser['captureSession'] {
  return {
    surface: 'LEGACY',
    clientSessionId: null,
    installationIdSha256: null,
    membershipId: null,
    version: null,
    expiresAt: null,
  };
}

/**
 * Upper bound on memberships pulled before picking the active one. A user in
 * more orgs than this is unexpected; the cap just protects the query.
 */
const MAX_MEMBERSHIPS_CONSIDERED = 50;

const MEMBERSHIP_ROLE_PRIORITY: Record<string, number> = {
  owner: 0,
  admin: 1,
  member: 2,
};

export interface MembershipBillingRow {
  role: string;
  createdAt: Date;
  billingStatus: string | null;
  billingTier: string | null;
}

/**
 * Deterministically choose a user's active organization membership.
 *
 * Preference order:
 *   1. Organizations with an active/trialing paid subscription.
 *   2. Higher privilege role (owner > admin > member).
 *   3. Oldest membership (stable tiebreaker).
 *
 * This replaces an unordered `LIMIT 1` whose result depended on Postgres heap
 * order and flipped whenever a membership row was rewritten, sending subscribed
 * multi-org users to billing.
 */
export function pickPreferredMembership<T extends MembershipBillingRow>(rows: T[]): T | null {
  if (rows.length === 0) {
    return null;
  }
  return [...rows].sort(compareMembershipPreference)[0];
}

function compareMembershipPreference(a: MembershipBillingRow, b: MembershipBillingRow): number {
  const paidRank = (isPaidMembership(a) ? 0 : 1) - (isPaidMembership(b) ? 0 : 1);
  if (paidRank !== 0) {
    return paidRank;
  }
  const roleRank =
    (MEMBERSHIP_ROLE_PRIORITY[a.role] ?? 3) - (MEMBERSHIP_ROLE_PRIORITY[b.role] ?? 3);
  if (roleRank !== 0) {
    return roleRank;
  }
  return a.createdAt.getTime() - b.createdAt.getTime();
}

function isPaidMembership(row: MembershipBillingRow): boolean {
  return isPaidStatus(row.billingStatus) && row.billingTier !== null && row.billingTier !== 'free';
}
