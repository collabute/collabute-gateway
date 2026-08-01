import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  HttpCode,
  HttpStatus,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import type { RequestUser } from '@/identity/session/types';
import { RequirePermissions } from '@/identity/permissions/permissions.guard';
import { Permission } from '@/identity/permissions/permissions.constants';
import { TeamService } from './team.service';
import {
  sendInvitationSchema,
  updateMemberRoleSchema,
  updateOrgSettingsSchema,
  updateIntegrationSettingsSchema,
  type SendInvitationDto,
  type UpdateMemberRoleDto,
  type UpdateOrgSettingsDto,
  type UpdateIntegrationSettingsDto,
} from './team.types';

@Controller('api/team')
export class TeamController {
  constructor(private readonly teamService: TeamService) {}

  // ─── Organization Settings ─────────────────────────────────────────────

  @Get('settings')
  async getOrgSettings(@CurrentUser() user: RequestUser) {
    const organizationId = this.requireOrganization(user);
    return this.teamService.getOrgSettings(organizationId);
  }

  @Patch('settings')
  @RequirePermissions(Permission.ORG_UPDATE)
  async updateOrgSettings(@CurrentUser() user: RequestUser, @Body() body: UpdateOrgSettingsDto) {
    const parsed = updateOrgSettingsSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.errors);
    }

    const changesPolicy =
      parsed.data.allowMemberInvites !== undefined ||
      parsed.data.requireAdminApproval !== undefined ||
      parsed.data.meetingAutoShareMode !== undefined ||
      parsed.data.meetingAutoShareUserIds !== undefined;
    if (changesPolicy && !user.permissions.includes(Permission.POLICY_UPDATE)) {
      throw new ForbiddenException('Policy update permission is required');
    }

    const organizationId = this.requireOrganization(user);
    return this.teamService.updateOrgSettings(user.id, organizationId, parsed.data);
  }

  // ─── Members ───────────────────────────────────────────────────────────

  @Get('members')
  @RequirePermissions(Permission.MEMBER_VIEW)
  async listMembers(@CurrentUser() user: RequestUser) {
    const organizationId = this.requireOrganization(user);
    return this.teamService.listMembers(organizationId);
  }

  @Patch('members/:memberId/role')
  @RequirePermissions(Permission.MEMBER_ROLE_UPDATE)
  async updateMemberRole(
    @CurrentUser() user: RequestUser,
    @Param('memberId') memberId: string,
    @Body() body: UpdateMemberRoleDto,
  ) {
    const parsed = updateMemberRoleSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.errors);
    }

    const organizationId = this.requireOrganization(user);
    return this.teamService.updateMemberRole(user.id, organizationId, memberId, parsed.data.role);
  }

  @Delete('members/:memberId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermissions(Permission.MEMBER_REMOVE)
  async removeMember(@CurrentUser() user: RequestUser, @Param('memberId') memberId: string) {
    const organizationId = this.requireOrganization(user);
    await this.teamService.removeMember(user.id, organizationId, memberId);
  }

  // ─── Invitations ───────────────────────────────────────────────────────

  @Post('invite')
  @RequirePermissions(Permission.MEMBER_INVITE)
  async sendInvitation(@CurrentUser() user: RequestUser, @Body() body: SendInvitationDto) {
    const parsed = sendInvitationSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.errors);
    }

    const organizationId = this.requireOrganization(user);
    return this.teamService.sendInvitation(
      user.id,
      user.email,
      organizationId,
      parsed.data,
      user.membership?.role,
    );
  }

  @Get('invitations')
  @RequirePermissions(Permission.MEMBER_VIEW)
  async listInvitations(@CurrentUser() user: RequestUser) {
    const organizationId = this.requireOrganization(user);
    return this.teamService.listInvitations(organizationId);
  }

  @Delete('invitations/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermissions(Permission.MEMBER_INVITE)
  async revokeInvitation(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    const organizationId = this.requireOrganization(user);
    await this.teamService.revokeInvitation(user.id, id, organizationId);
  }

  @Post('invitations/:id/approve')
  @RequirePermissions(Permission.MEMBER_INVITE)
  async approveInvitation(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    const organizationId = this.requireOrganization(user);
    return this.teamService.approveInvitation(user.id, id, organizationId);
  }

  @Post('invitations/:id/reject')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermissions(Permission.MEMBER_INVITE)
  async rejectInvitation(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    const organizationId = this.requireOrganization(user);
    await this.teamService.rejectInvitation(user.id, id, organizationId);
  }

  // ─── Integration Settings ──────────────────────────────────────────────

  @Get('integrations')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async listIntegrationSettings(@CurrentUser() user: RequestUser) {
    const organizationId = this.requireOrganization(user);
    return this.teamService.listIntegrationSettings(organizationId);
  }

  @Get('integrations/:type')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async getIntegrationSettings(
    @CurrentUser() user: RequestUser,
    @Param('type') integrationType: string,
  ) {
    const organizationId = this.requireOrganization(user);
    return this.teamService.getIntegrationSettings(organizationId, integrationType);
  }

  @Patch('integrations/:type')
  @RequirePermissions(Permission.INTEGRATION_CONFIGURE)
  async updateIntegrationSettings(
    @CurrentUser() user: RequestUser,
    @Param('type') integrationType: string,
    @Body() body: UpdateIntegrationSettingsDto,
  ) {
    const parsed = updateIntegrationSettingsSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.errors);
    }

    const organizationId = this.requireOrganization(user);
    return this.teamService.updateIntegrationSettings(
      user.id,
      organizationId,
      integrationType,
      parsed.data,
    );
  }

  // ─── Activity Log ──────────────────────────────────────────────────────

  @Get('activity')
  @RequirePermissions(Permission.ACTIVITY_VIEW)
  async getActivityLog(
    @CurrentUser() user: RequestUser,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
    @Query('resourceType') resourceType?: string,
  ) {
    const organizationId = this.requireOrganization(user);
    return this.teamService.getActivityLog(organizationId, {
      limit: limit ? parseInt(limit, 10) : undefined,
      offset: offset ? parseInt(offset, 10) : undefined,
      resourceType,
    });
  }

  // ─── User Permissions ──────────────────────────────────────────────────

  @Get('my-permissions')
  async getMyPermissions(@CurrentUser() user: RequestUser) {
    return {
      role: user.membership?.role ?? null,
      permissions: user.permissions,
      organizationId: user.activeOrganizationId,
    };
  }

  // ─── Helpers ───────────────────────────────────────────────────────────

  private requireOrganization(user: RequestUser): string {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new ForbiddenException('Organization membership required');
    }
    return organizationId;
  }
}
