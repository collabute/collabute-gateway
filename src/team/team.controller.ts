import {
  Controller,
  Get,
  Post,
  Delete,
  Body,
  Param,
  HttpCode,
  HttpStatus,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import type { RequestUser } from '@/session/types';
import { TeamService } from './team.service';
import { sendInvitationSchema, type SendInvitationDto } from './team.types';

@Controller('api/team')
export class TeamController {
  constructor(private readonly teamService: TeamService) {}

  @Post('invite')
  async sendInvitation(@CurrentUser() user: RequestUser, @Body() body: SendInvitationDto) {
    const parsed = sendInvitationSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.errors);
    }

    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new ForbiddenException('Organization required to send invitations');
    }

    this.requireAdminOrOwner(user);

    return this.teamService.sendInvitation(user.id, user.email, organizationId, parsed.data);
  }

  @Get('members')
  async listMembers(@CurrentUser() user: RequestUser) {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new ForbiddenException('Organization required to list members');
    }

    return this.teamService.listMembers(organizationId);
  }

  @Get('invitations')
  async listInvitations(@CurrentUser() user: RequestUser) {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new ForbiddenException('Organization required to list invitations');
    }

    return this.teamService.listInvitations(organizationId);
  }

  @Delete('invitations/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async revokeInvitation(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new ForbiddenException('Organization required to revoke invitations');
    }

    this.requireAdminOrOwner(user);

    await this.teamService.revokeInvitation(id, organizationId);
  }

  private requireAdminOrOwner(user: RequestUser): void {
    const role = user.membership?.role;
    if (role !== 'admin' && role !== 'owner') {
      throw new ForbiddenException('Admin or owner role required');
    }
  }
}
