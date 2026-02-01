import {
  Injectable,
  Logger,
  BadRequestException,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import { WorkOS } from '@workos-inc/node';
import { DrizzleService } from '@/database/drizzle.service';
import { ConfigService } from '@/config/config.service';
import { user, member, invitation } from '@/database/schema';
import { eq, and } from 'drizzle-orm';
import type { SendInvitationDto, TeamMemberResponse, TeamInvitationResponse } from './team.types';

@Injectable()
export class TeamService {
  private readonly logger = new Logger(TeamService.name);
  private readonly workos: WorkOS;

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly configService: ConfigService,
  ) {
    this.workos = new WorkOS(this.configService.get('WORKOS_API_KEY'));
  }

  async sendInvitation(
    inviterId: string,
    inviterEmail: string,
    organizationId: string,
    dto: SendInvitationDto,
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

    // Check for pending invitation
    const existingInvitation = await this.drizzle.db
      .select({ id: invitation.id })
      .from(invitation)
      .where(
        and(
          eq(invitation.organizationId, organizationId),
          eq(invitation.email, email),
          eq(invitation.status, 'pending'),
        ),
      )
      .limit(1);

    if (existingInvitation.length > 0) {
      throw new ConflictException('Invitation already pending for this email');
    }

    // Send via WorkOS
    const workosInvitation = await this.workos.userManagement.sendInvitation({
      email,
      organizationId,
      inviterUserId: inviterId,
      roleSlug: 'member',
      expiresInDays: 7,
    });

    this.logger.log(`Invitation sent to ${email} for org ${organizationId}`);

    // Store locally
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

    // Get inviter name
    const [inviter] = await this.drizzle.db
      .select({ name: user.name })
      .from(user)
      .where(eq(user.id, inviterId))
      .limit(1);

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
      .where(and(eq(invitation.organizationId, organizationId), eq(invitation.status, 'pending')));

    return invitations.map((inv) => ({
      id: inv.id,
      email: inv.email,
      role: inv.role,
      status: inv.status,
      expiresAt: inv.expiresAt,
      createdAt: inv.createdAt,
      inviterName: inv.inviterName,
    }));
  }

  async revokeInvitation(invitationId: string, organizationId: string): Promise<void> {
    // Verify invitation belongs to org
    const [inv] = await this.drizzle.db
      .select({ id: invitation.id, organizationId: invitation.organizationId })
      .from(invitation)
      .where(and(eq(invitation.id, invitationId), eq(invitation.organizationId, organizationId)))
      .limit(1);

    if (!inv) {
      throw new NotFoundException('Invitation not found');
    }

    // Revoke in WorkOS
    await this.workos.userManagement.revokeInvitation(invitationId);

    // Update local status
    await this.drizzle.db
      .update(invitation)
      .set({ status: 'revoked' })
      .where(eq(invitation.id, invitationId));

    this.logger.log(`Invitation ${invitationId} revoked`);
  }
}
