import { Controller, ForbiddenException, Get, Header, Param } from '@nestjs/common';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import type { RequestUser } from '@/identity/session/types';
import { Permission } from '@/identity/permissions/permissions.constants';
import { RequirePermissions } from '@/identity/permissions/permissions.guard';
import { MeetingTrailService } from './meeting-trail.service';
import type { MeetingTrailResponse } from './meeting-trail.types';

/**
 * Served by the gateway rather than proxied to meeting-service: the trail
 * needs the memory graph and GitHub, which live here.
 */
@Controller('api/meetings')
export class MeetingTrailController {
  constructor(private readonly meetingTrail: MeetingTrailService) {}

  @Get(':meetingId/trail')
  @RequirePermissions(Permission.MEETING_VIEW)
  @Header('Cache-Control', 'no-store')
  async getTrail(
    @CurrentUser() user: RequestUser,
    @Param('meetingId') meetingId: string,
  ): Promise<MeetingTrailResponse> {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) throw new ForbiddenException('Organization membership required');

    return this.meetingTrail.getTrail({ meetingId, organizationId, user });
  }
}
