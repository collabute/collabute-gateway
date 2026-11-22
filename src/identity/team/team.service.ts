import {
  Injectable,
  Logger,
  BadRequestException,
  NotFoundException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { WorkOS } from '@workos-inc/node';
import { DrizzleService } from '@/database/drizzle.service';
import { ConfigService } from '@/core/config/config.service';
import { account, user, member, invitation, organization } from '@/database/schema';
import { recordAutomationEvent } from '@/core/email/composer/automation-events';
import {
  organizationSettings,
  organizationIntegrationSettings,
  organizationActivityLog,
} from '@/database/schema/organization-settings';
import { eq, and, asc, desc, inArray, ne } from 'drizzle-orm';
import type {
  SendInvitationDto,
  TeamMemberResponse,
  TeamInvitationResponse,
  OrgSettingsResponse,
  IntegrationSettingsResponse,
  ActivityLogResponse,
  UpdateOrgSettingsDto,
  UpdateIntegrationSettingsDto,
} from './team.types';
import { RoleValue, isRoleAtLeast } from '@/identity/permissions/permissions.constants';
import { BillingService } from '@/commerce/billing/billing.service';
import { EmailService } from '@/core/email/email.service';
import { AgentAccessService } from '@/agent/agent-access/agent-access.service';

@Injectable()
export class TeamService {
  private readonly logger = new Logger(TeamService.name);
  private readonly workos: WorkOS;

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly configService: ConfigService,
    private readonly billingService: BillingService,
    private readonly emailService: EmailService,
    private readonly agentAccess: AgentAccessService,
  ) {
    this.workos = new WorkOS(this.configService.get('WORKOS_API_KEY'));
  }

  async sendInvitation(
    inviterId: string,
    inviterEmail: string,
    organizationId: string,
    dto: SendInvitationDto,
    inviterRole?: string,
  ): Promise<TeamInvitationResponse> {
    const { email } = dto;

    // Block self-invite
    if (email.toLowerCase() === inviterEmail.toLowerCase()) {
      throw new BadRequestException('Cannot invite yourself');
    }

    // Check if already a member
    const existingMember = await this.drizzle.db
      .select({ id: member.id })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(and(eq(member.organizationId, organizationId), eq(user.email, email)))
      .limit(1);

    if (existingMember.length > 0) {
      throw new ConflictException('User is already a member of this organization');
    }

    // Check for pending/pending_approval invitation
    const existingInvitation = await this.drizzle.db
      .select({ id: invitation.id, status: invitation.status })
      .from(invitation)
      .where(and(eq(invitation.organizationId, organizationId), eq(invitation.email, email)));

    const hasPending = existingInvitation.some(
      (inv) => inv.status === 'pending' || inv.status === 'pending_approval',
    );
    if (hasPending) {
      throw new ConflictException('Invitation already pending for this email');
    }

    // Load org settings to determine approval flow
    const settings = await this.getOrgSettings(organizationId);
    const isAdminOrOwner = inviterRole === 'admin' || inviterRole === 'owner';

    // If member invites disabled and inviter is not admin/owner, reject
    if (!settings.allowMemberInvites && !isAdminOrOwner) {
      throw new ForbiddenException('Member invites are disabled. Ask an admin to invite.');
    }

    const currentCounts = await this.billingService.getReservedTeamCounts(organizationId);
    await this.billingService.assertPlanAllowsReservedTeamSize(
      organizationId,
      currentCounts.billingTeamSize + 1,
    );

    // Determine if approval is required
    const needsApproval = settings.requireAdminApproval && !isAdminOrOwner;

    // Get inviter name
    const [inviter] = await this.drizzle.db
      .select({ name: user.name })
      .from(user)
      .where(eq(user.id, inviterId))
      .limit(1);

    if (needsApproval) {
      // Store locally with pending_approval status — do NOT call WorkOS yet
      const id = `inv_req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

      await this.drizzle.db.insert(invitation).values({
        id,
        organizationId,
        email,
        role: 'member',
        status: 'pending_approval',
        expiresAt,
        inviterId,
      });
      this.billingService.scheduleSeatQuantitySync(organizationId);

      await this.logActivity(
        inviterId,
        organizationId,
        'member:invite_requested',
        'invitation',
        id,
        { email },
      );

      this.logger.log(`Invite request created for ${email} (pending admin approval)`);

      return {
        id,
        email,
        role: 'member',
        status: 'pending_approval',
        expiresAt,
        createdAt: new Date(),
        inviterName: inviter?.name ?? null,
      };
    }

    // Direct send via WorkOS (admin/owner or no approval required)
    const workosInvitation = await this.workos.userManagement.sendInvitation({
      email,
      organizationId,
      inviterUserId: inviterId,
      roleSlug: 'member',
      expiresInDays: 7,
    });

    this.logger.log(`Invitation sent to ${email} for org ${organizationId}`);

    const expiresAt = workosInvitation.expiresAt
      ? new Date(workosInvitation.expiresAt)
      : new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    await this.drizzle.db.insert(invitation).values({
      id: workosInvitation.id,
      organizationId,
      email,
      role: 'member',
      status: 'pending',
      expiresAt,
      inviterId,
    });
    this.billingService.scheduleSeatQuantitySync(organizationId);

    await this.logActivity(
      inviterId,
      organizationId,
      'member:invited',
      'invitation',
      workosInvitation.id,
      { email },
    );
    await this.recordInviteEvent({
      invitationId: workosInvitation.id,
      organizationId,
      email,
      inviterName: inviter?.name ?? null,
      inviteUrl: workosInvitation.acceptInvitationUrl,
    });

    return {
      id: workosInvitation.id,
      email,
      role: 'member',
      status: 'pending',
      expiresAt,
      createdAt: new Date(),
      inviterName: inviter?.name ?? null,
    };
  }

  /** Lets email automations (the invite reminder) start from a sent invite. */
  private async recordInviteEvent(input: {
    invitationId: string;
    organizationId: string;
    email: string;
    inviterName: string | null;
    inviteUrl: string | null | undefined;
  }): Promise<void> {
    const [org] = await this.drizzle.db
      .select({ name: organization.name })
      .from(organization)
      .where(eq(organization.id, input.organizationId))
      .limit(1)
      .catch(() => []);
    await recordAutomationEvent(
      this.drizzle.db,
      {
        name: 'team.invite_sent',
        email: input.email,
        data: {
          invitation_id: input.invitationId,
          inviter_name: input.inviterName ?? '',
          team_name: org?.name ?? '',
          invite_url: input.inviteUrl ?? '',
        },
        dedupeKey: `team.invite_sent:${input.invitationId}`,
      },
      this.logger,
    );
  }

  async listMembers(organizationId: string): Promise<TeamMemberResponse[]> {
    const members = await this.drizzle.db
      .select({
        id: member.id,
        userId: member.userId,
        role: member.role,
        joinedAt: member.createdAt,
        name: user.name,
        email: user.email,
        jobTitle: user.jobTitle,
        image: user.image,
      })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(eq(member.organizationId, organizationId));

    return members.map((m) => ({
      id: m.id,
      userId: m.userId,
      name: m.name,
      email: m.email,
      role: m.role,
      jobTitle: m.jobTitle,
      image: m.image,
      joinedAt: m.joinedAt,
    }));
  }

  async listInvitations(organizationId: string): Promise<TeamInvitationResponse[]> {
    const invitations = await this.drizzle.db
      .select({
        id: invitation.id,
        email: invitation.email,
        role: invitation.role,
        status: invitation.status,
        expiresAt: invitation.expiresAt,
        createdAt: invitation.createdAt,
        inviterName: user.name,
      })
      .from(invitation)
      .innerJoin(user, eq(user.id, invitation.inviterId))
      .where(
        and(
          eq(invitation.organizationId, organizationId),
          inArray(invitation.status, ['pending', 'pending_approval']),
        ),
      );

    const memberEmails = await this.drizzle.db
      .select({ email: user.email })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(eq(member.organizationId, organizationId));
    const memberEmailSet = new Set(memberEmails.map((row) => row.email.toLowerCase()));

    return invitations
      .filter((inv) => !memberEmailSet.has(inv.email.toLowerCase()))
      .map((inv) => ({
        id: inv.id,
        email: inv.email,
        role: inv.role,
        status: inv.status,
        expiresAt: inv.expiresAt,
        createdAt: inv.createdAt,
        inviterName: inv.inviterName,
      }));
  }

  async revokeInvitation(
    actorId: string,
    invitationId: string,
    organizationId: string,
  ): Promise<void> {
    // Verify invitation belongs to org
    const [inv] = await this.drizzle.db
      .select({
        id: invitation.id,
        organizationId: invitation.organizationId,
        email: invitation.email,
        status: invitation.status,
      })
      .from(invitation)
      .where(and(eq(invitation.id, invitationId), eq(invitation.organizationId, organizationId)))
      .limit(1);

    if (!inv) {
      throw new NotFoundException('Invitation not found');
    }

    if (inv.status === 'pending') {
      try {
        await this.workos.userManagement.revokeInvitation(invitationId);
      } catch (error) {
        if (!isWorkOsInviteAlreadyClosed(error)) {
          throw error;
        }
        this.logger.warn(
          `WorkOS invite ${invitationId} is already closed; marking local row revoked`,
        );
      }
    }

    // Update local status
    await this.drizzle.db
      .update(invitation)
      .set({ status: 'revoked' })
      .where(eq(invitation.id, invitationId));

    // Log activity
    await this.logActivity(
      actorId,
      organizationId,
      'member:invitation_revoked',
      'invitation',
      invitationId,
      {
        email: inv.email,
      },
    );

    this.logger.log(`Invitation ${invitationId} revoked`);
    this.billingService.scheduleSeatQuantitySync(organizationId);
  }

  async approveInvitation(
    approverId: string,
    invitationId: string,
    organizationId: string,
  ): Promise<TeamInvitationResponse> {
    const [inv] = await this.drizzle.db
      .select()
      .from(invitation)
      .where(
        and(
          eq(invitation.id, invitationId),
          eq(invitation.organizationId, organizationId),
          eq(invitation.status, 'pending_approval'),
        ),
      )
      .limit(1);

    if (!inv) {
      throw new NotFoundException('Pending approval request not found');
    }

    const currentCounts = await this.billingService.getReservedTeamCounts(organizationId);
    await this.billingService.assertPlanAllowsReservedTeamSize(
      organizationId,
      currentCounts.billingTeamSize,
    );

    // Send via WorkOS now
    const workosInvitation = await this.workos.userManagement.sendInvitation({
      email: inv.email,
      organizationId,
      inviterUserId: inv.inviterId,
      roleSlug: inv.role ?? 'member',
      expiresInDays: 7,
    });

    const expiresAt = workosInvitation.expiresAt
      ? new Date(workosInvitation.expiresAt)
      : new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    // Update local record: swap status to pending, store approval metadata and new WorkOS ID
    await this.drizzle.db
      .update(invitation)
      .set({
        id: workosInvitation.id,
        status: 'pending',
        expiresAt,
        approvedBy: approverId,
        approvedAt: new Date(),
      })
      .where(eq(invitation.id, invitationId));
    this.billingService.scheduleSeatQuantitySync(organizationId);

    const [inviter] = await this.drizzle.db
      .select({ name: user.name })
      .from(user)
      .where(eq(user.id, inv.inviterId))
      .limit(1);

    await this.logActivity(
      approverId,
      organizationId,
      'member:invite_approved',
      'invitation',
      workosInvitation.id,
      {
        email: inv.email,
        originalRequestId: invitationId,
      },
    );

    this.logger.log(`Invitation ${invitationId} approved by ${approverId}, WorkOS invite sent`);
    await this.recordInviteEvent({
      invitationId: workosInvitation.id,
      organizationId,
      email: inv.email,
      inviterName: inviter?.name ?? null,
      inviteUrl: workosInvitation.acceptInvitationUrl,
    });

    return {
      id: workosInvitation.id,
      email: inv.email,
      role: inv.role,
      status: 'pending',
      expiresAt,
      createdAt: inv.createdAt,
      inviterName: inviter?.name ?? null,
    };
  }

  async rejectInvitation(
    actorId: string,
    invitationId: string,
    organizationId: string,
  ): Promise<void> {
    const [inv] = await this.drizzle.db
      .select({ id: invitation.id, email: invitation.email })
      .from(invitation)
      .where(
        and(
          eq(invitation.id, invitationId),
          eq(invitation.organizationId, organizationId),
          eq(invitation.status, 'pending_approval'),
        ),
      )
      .limit(1);

    if (!inv) {
      throw new NotFoundException('Pending approval request not found');
    }

    await this.drizzle.db
      .update(invitation)
      .set({ status: 'rejected' })
      .where(eq(invitation.id, invitationId));

    await this.logActivity(
      actorId,
      organizationId,
      'member:invite_rejected',
      'invitation',
      invitationId,
      {
        email: inv.email,
      },
    );

    this.logger.log(`Invitation request ${invitationId} rejected by ${actorId}`);
    this.billingService.scheduleSeatQuantitySync(organizationId);
  }

  // ─── Organization Settings ─────────────────────────────────────────────

  async getOrgSettings(organizationId: string): Promise<OrgSettingsResponse> {
    let [settings] = await this.drizzle.db
      .select()
      .from(organizationSettings)
      .where(eq(organizationSettings.organizationId, organizationId))
      .limit(1);

    // Create default settings if none exist
    if (!settings) {
      [settings] = await this.drizzle.db
        .insert(organizationSettings)
        .values({ organizationId })
        .returning();
    }

    return settings;
  }

  async updateOrgSettings(
    actorId: string,
    organizationId: string,
    updates: UpdateOrgSettingsDto,
  ): Promise<OrgSettingsResponse> {
    // Ensure settings exist
    const current = await this.getOrgSettings(organizationId);

    const meetingAutoShareMode =
      updates.meetingAutoShareMode ?? current.meetingAutoShareMode;
    const meetingAutoShareUserIds = Array.from(
      new Set(updates.meetingAutoShareUserIds ?? current.meetingAutoShareUserIds),
    );
    const changesMeetingAutoSharePolicy =
      updates.meetingAutoShareMode !== undefined ||
      updates.meetingAutoShareUserIds !== undefined;

    if (
      changesMeetingAutoSharePolicy &&
      meetingAutoShareMode === 'selected' &&
      meetingAutoShareUserIds.length === 0
    ) {
      throw new BadRequestException('Select at least one teammate for meeting context access');
    }

    if (changesMeetingAutoSharePolicy && meetingAutoShareUserIds.length > 0) {
      const eligibleMembers = await this.drizzle.db
        .select({ userId: member.userId })
        .from(member)
        .where(
          and(
            eq(member.organizationId, organizationId),
            inArray(member.userId, meetingAutoShareUserIds),
          ),
        );
      const eligibleUserIds = new Set(eligibleMembers.map((item) => item.userId));
      const invalidUserIds = meetingAutoShareUserIds.filter(
        (userId) => !eligibleUserIds.has(userId),
      );
      if (invalidUserIds.length > 0) {
        throw new BadRequestException('Meeting context recipients must be active team members');
      }
    }

    const [updated] = await this.drizzle.db
      .update(organizationSettings)
      .set({
        ...updates,
        ...(updates.meetingAutoShareUserIds !== undefined
          ? { meetingAutoShareUserIds }
          : {}),
      })
      .where(eq(organizationSettings.organizationId, organizationId))
      .returning();

    // Log activity
    await this.logActivity(
      actorId,
      organizationId,
      'org:settings_updated',
      'settings',
      updated.id,
      {
        changes: updates,
      },
    );

    return updated;
  }

  // ─── Member Role Management ────────────────────────────────────────────

  async updateMemberRole(
    actorId: string,
    organizationId: string,
    memberId: string,
    newRole: RoleValue,
  ): Promise<TeamMemberResponse> {
    // Get target member
    const [targetMember] = await this.drizzle.db
      .select({
        id: member.id,
        userId: member.userId,
        role: member.role,
        organizationId: member.organizationId,
      })
      .from(member)
      .where(and(eq(member.id, memberId), eq(member.organizationId, organizationId)))
      .limit(1);

    if (!targetMember) {
      throw new NotFoundException('Member not found');
    }

    // Prevent changing own role
    if (targetMember.userId === actorId) {
      throw new ForbiddenException('Cannot change your own role');
    }

    // Get actor's role
    const [actor] = await this.drizzle.db
      .select({ role: member.role })
      .from(member)
      .where(and(eq(member.userId, actorId), eq(member.organizationId, organizationId)))
      .limit(1);

    const actorRole = (actor?.role ?? 'member') as RoleValue;
    const targetCurrentRole = targetMember.role as RoleValue;

    // Cannot demote/promote to a role higher than your own
    if (!isRoleAtLeast(actorRole, newRole)) {
      throw new ForbiddenException('Cannot assign a role higher than your own');
    }

    // Cannot change role of someone with equal or higher role (except owner can change admin)
    if (isRoleAtLeast(targetCurrentRole, actorRole) && actorRole !== 'owner') {
      throw new ForbiddenException('Cannot change role of a user with equal or higher role');
    }

    // Owner role can only be transferred, not assigned
    if (newRole === 'owner') {
      throw new ForbiddenException('Owner role can only be transferred, use transfer ownership');
    }

    const oldRole = targetMember.role;

    const membershipIds = await this.resolveWorkosOrganizationMembershipIds(
      targetMember.userId,
      organizationId,
    );
    if (membershipIds.length === 0) {
      throw new BadRequestException('WorkOS membership was not found for this member');
    }

    for (const membershipId of membershipIds) {
      await this.workos.userManagement.updateOrganizationMembership(membershipId, {
        roleSlug: newRole,
      });
    }

    // Update locally
    await this.drizzle.db.update(member).set({ role: newRole }).where(eq(member.id, memberId));

    // Log activity
    await this.logActivity(actorId, organizationId, 'member:role_updated', 'member', memberId, {
      oldRole,
      newRole,
      targetUserId: targetMember.userId,
    });

    // Fire-and-forget notification email. A send failure must never fail the
    // role-change operation itself.
    void this.emailService
      .sendTransactional({
        userId: targetMember.userId,
        organizationId,
        transactionalKind: 'ROLE_CHANGED',
        // Includes `newRole`: without it, a promote-then-revert within the
        // same minute bucket would dedupe the second (genuinely different)
        // role-change email away.
        dedupeKey: `transactional:role-changed:${memberId}:${newRole}:${Math.floor(Date.now() / 60_000)}`,
        title: `Your role was changed to ${newRole}`,
        description: `Your role in this organization has been updated to ${newRole}.`,
      })
      .catch((err) => {
        this.logger.error(`Role-changed email failed for member ${memberId}: ${(err as Error).message}`);
      });

    // Return updated member
    const members = await this.listMembers(organizationId);
    return members.find((m) => m.id === memberId)!;
  }

  /**
   * Hands the organization to a teammate when its only owner deletes their
   * account: the earliest admin, else the earliest member. No-op when another
   * owner exists or nobody else is in the organization.
   */
  async transferOwnershipFromDeletedOwner(
    organizationId: string,
    leavingUserId: string,
  ): Promise<void> {
    const others = await this.drizzle.db
      .select({ id: member.id, userId: member.userId, role: member.role })
      .from(member)
      .where(and(eq(member.organizationId, organizationId), ne(member.userId, leavingUserId)))
      .orderBy(asc(member.createdAt));
    if (others.length === 0 || others.some((m) => m.role === 'owner')) return;

    const successor = others.find((m) => m.role === 'admin') ?? others[0];
    const membershipIds = await this.resolveWorkosOrganizationMembershipIds(
      successor.userId,
      organizationId,
    );
    for (const membershipId of membershipIds) {
      await this.workos.userManagement.updateOrganizationMembership(membershipId, {
        roleSlug: 'owner',
      });
    }
    await this.drizzle.db.update(member).set({ role: 'owner' }).where(eq(member.id, successor.id));
    await this.logActivity(leavingUserId, organizationId, 'member:role_updated', 'member', successor.id, {
      oldRole: successor.role,
      newRole: 'owner',
      targetUserId: successor.userId,
      reason: 'previous_owner_deleted_account',
    });
  }

  async removeMember(actorId: string, organizationId: string, memberId: string): Promise<void> {
    // Get target member
    const [targetMember] = await this.drizzle.db
      .select({
        id: member.id,
        userId: member.userId,
        role: member.role,
      })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(and(eq(member.id, memberId), eq(member.organizationId, organizationId)))
      .limit(1);

    if (!targetMember) {
      throw new NotFoundException('Member not found');
    }

    // Cannot remove self
    if (targetMember.userId === actorId) {
      throw new ForbiddenException('Cannot remove yourself');
    }

    // Cannot remove owner
    if (targetMember.role === 'owner') {
      throw new ForbiddenException('Cannot remove the owner');
    }

    // Get actor's role
    const [actor] = await this.drizzle.db
      .select({ role: member.role })
      .from(member)
      .where(and(eq(member.userId, actorId), eq(member.organizationId, organizationId)))
      .limit(1);

    const actorRole = (actor?.role ?? 'member') as RoleValue;
    const targetRole = targetMember.role as RoleValue;

    // Cannot remove someone with equal or higher role
    if (isRoleAtLeast(targetRole, actorRole) && actorRole !== 'owner') {
      throw new ForbiddenException('Cannot remove a user with equal or higher role');
    }

    // Local member ids are not WorkOS membership ids. Resolve om_… first and
    // refuse the local delete when WorkOS still has the membership.
    await this.deleteWorkosOrganizationAccess(targetMember.userId, organizationId);

    // Fire-and-forget notification email. Captured BEFORE the local delete
    // below removes the member row (a post-delete lookup would return
    // nothing). A send failure must never fail the removal itself.
    void this.emailService
      .sendTransactional({
        userId: targetMember.userId,
        organizationId,
        transactionalKind: 'MEMBER_REMOVED',
        dedupeKey: `transactional:member-removed:${memberId}:${Math.floor(Date.now() / 60_000)}`,
        title: `You were removed from this organization`,
        description: `You no longer have access to this organization on Collabute.`,
      })
      .catch((err) => {
        this.logger.error(`Member-removed email failed for member ${memberId}: ${(err as Error).message}`);
      });

    // Remove locally
    await this.drizzle.db.delete(member).where(eq(member.id, memberId));
    await this.agentAccess.revokeAllForMember(targetMember.userId, organizationId);

    // Log activity
    await this.logActivity(actorId, organizationId, 'member:removed', 'member', memberId, {
      targetUserId: targetMember.userId,
      targetRole: targetMember.role,
    });

    this.logger.log(`Member ${memberId} removed from org ${organizationId}`);
    this.billingService.scheduleSeatQuantitySync(organizationId);
  }

  // ─── Integration Settings ──────────────────────────────────────────────

  async listIntegrationSettings(organizationId: string): Promise<IntegrationSettingsResponse[]> {
    const settings = await this.drizzle.db
      .select()
      .from(organizationIntegrationSettings)
      .where(eq(organizationIntegrationSettings.organizationId, organizationId));

    return settings;
  }

  async getIntegrationSettings(
    organizationId: string,
    integrationType: string,
  ): Promise<IntegrationSettingsResponse | null> {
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

    return settings ?? null;
  }

  async updateIntegrationSettings(
    actorId: string,
    organizationId: string,
    integrationType: string,
    updates: UpdateIntegrationSettingsDto,
  ): Promise<IntegrationSettingsResponse> {
    const existing = await this.getIntegrationSettings(organizationId, integrationType);

    let result: IntegrationSettingsResponse;

    if (existing) {
      const [updated] = await this.drizzle.db
        .update(organizationIntegrationSettings)
        .set(updates)
        .where(
          and(
            eq(organizationIntegrationSettings.organizationId, organizationId),
            eq(organizationIntegrationSettings.integrationType, integrationType),
          ),
        )
        .returning();
      result = updated;
    } else {
      const [created] = await this.drizzle.db
        .insert(organizationIntegrationSettings)
        .values({
          organizationId,
          integrationType,
          ...updates,
          installedBy: actorId,
          installedAt: new Date(),
        })
        .returning();
      result = created;
    }

    // Log activity
    await this.logActivity(
      actorId,
      organizationId,
      existing ? 'integration:settings_updated' : 'integration:settings_created',
      'integration',
      result.id,
      { integrationType, changes: updates },
    );

    return result;
  }

  // ─── Activity Log ──────────────────────────────────────────────────────

  async getActivityLog(
    organizationId: string,
    options?: { limit?: number; offset?: number; resourceType?: string },
  ): Promise<ActivityLogResponse[]> {
    const limit = options?.limit ?? 50;
    const offset = options?.offset ?? 0;

    const whereCondition = options?.resourceType
      ? and(
          eq(organizationActivityLog.organizationId, organizationId),
          eq(organizationActivityLog.resourceType, options.resourceType),
        )
      : eq(organizationActivityLog.organizationId, organizationId);

    return this.drizzle.db
      .select({
        id: organizationActivityLog.id,
        organizationId: organizationActivityLog.organizationId,
        actorId: organizationActivityLog.actorId,
        actorName: user.name,
        actorEmail: user.email,
        action: organizationActivityLog.action,
        resourceType: organizationActivityLog.resourceType,
        resourceId: organizationActivityLog.resourceId,
        metadata: organizationActivityLog.metadata,
        createdAt: organizationActivityLog.createdAt,
      })
      .from(organizationActivityLog)
      .leftJoin(user, eq(user.id, organizationActivityLog.actorId))
      .where(whereCondition)
      .orderBy(desc(organizationActivityLog.createdAt))
      .limit(limit)
      .offset(offset);
  }

  // ─── Private Helpers ───────────────────────────────────────────────────

  /**
   * WorkOS organization membership ids (om_…) are not stored on the local
   * member row. The local user id is usually the WorkOS user id; email-linked
   * users keep the WorkOS id on the account row instead.
   */
  private async resolveWorkosOrganizationMembershipIds(
    localUserId: string,
    organizationId: string,
  ): Promise<string[]> {
    const directIds = await this.listWorkosMembershipIds(localUserId, organizationId);
    if (directIds.length > 0) {
      return directIds;
    }

    const linkedUserIds = await this.listLinkedWorkosUserIds(localUserId);
    const membershipIds = new Set<string>();
    for (const workosUserId of linkedUserIds) {
      for (const membershipId of await this.listWorkosMembershipIds(workosUserId, organizationId)) {
        membershipIds.add(membershipId);
      }
    }
    return [...membershipIds];
  }

  private async listLinkedWorkosUserIds(localUserId: string): Promise<string[]> {
    const links = await this.drizzle.db
      .select({ accountId: account.accountId })
      .from(account)
      .where(and(eq(account.providerId, 'workos'), eq(account.userId, localUserId)));

    return links
      .map((link) => link.accountId)
      .filter((workosUserId) => workosUserId.length > 0 && workosUserId !== localUserId);
  }

  private async listWorkosMembershipIds(
    workosUserId: string,
    organizationId: string,
  ): Promise<string[]> {
    try {
      const page = await this.workos.userManagement.listOrganizationMemberships({
        userId: workosUserId,
        organizationId,
        statuses: ['active', 'inactive', 'pending'],
      });
      const rows = await page.autoPagination();
      return rows
        .filter((row) => row.organizationId === organizationId)
        .map((row) => row.id);
    } catch (error) {
      if (isWorkOsResourceMissing(error)) {
        return [];
      }
      throw error;
    }
  }

  private async deleteWorkosOrganizationAccess(
    localUserId: string,
    organizationId: string,
  ): Promise<void> {
    const membershipIds = await this.resolveWorkosOrganizationMembershipIds(
      localUserId,
      organizationId,
    );

    for (const membershipId of membershipIds) {
      try {
        await this.workos.userManagement.deleteOrganizationMembership(membershipId);
      } catch (error) {
        if (isWorkOsResourceMissing(error)) {
          continue;
        }
        throw error;
      }
    }
  }

  private async logActivity(
    actorId: string,
    organizationId: string,
    action: string,
    resourceType: string,
    resourceId?: string,
    metadata?: Record<string, unknown>,
  ): Promise<void> {
    await this.drizzle.db.insert(organizationActivityLog).values({
      organizationId,
      actorId,
      action,
      resourceType,
      resourceId,
      metadata: metadata ?? {},
    });
  }
}

function isWorkOsResourceMissing(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }

  const status = 'status' in error ? error.status : undefined;
  const code = 'code' in error ? error.code : undefined;
  if (status === 404 || code === 'entity_not_found') {
    return true;
  }

  return error instanceof Error && error.message.toLowerCase().includes('not found');
}

function isWorkOsInviteAlreadyClosed(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }

  const message = error.message.toLowerCase();
  return (
    message.includes('invite is not pending') ||
    message.includes('invitation is not pending') ||
    message.includes('already been accepted') ||
    message.includes('already been revoked') ||
    message.includes('already expired')
  );
}
