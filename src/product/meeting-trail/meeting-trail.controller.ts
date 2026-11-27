import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import type { RequestUser } from '@/identity/session/types';
import { Permission } from '@/identity/permissions/permissions.constants';
import { RequirePermissions } from '@/identity/permissions/permissions.guard';
import { describeRecapEmailError, recapEmailSchema } from './meeting-recap-email';
import { MeetingRecapEmailService, type SendRecapResult } from './meeting-recap-email.service';
import { MeetingTrailService } from './meeting-trail.service';
import type { MeetingTrailResponse } from './meeting-trail.types';

const shareEventSchema = z.object({
  // Slack and Teams shares are recorded server-side when they're sent; only
  // shares the server can't see come from the app.
  channel: z.literal('email'),
  target: z.string().trim().min(1).max(320),
});

/**
 * Served by the gateway rather than proxied to meeting-service: the trail
 * needs the memory graph and GitHub, which live here.
 */
@Controller('api/meetings')
export class MeetingTrailController {
  constructor(
    private readonly meetingTrail: MeetingTrailService,
    private readonly recapEmail: MeetingRecapEmailService,
  ) {}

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

  @Post(':meetingId/share-events')
  @RequirePermissions(Permission.MEETING_VIEW)
  @HttpCode(HttpStatus.NO_CONTENT)
  async recordShareEvent(
    @CurrentUser() user: RequestUser,
    @Param('meetingId') meetingId: string,
    @Body() body: unknown,
  ): Promise<void> {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) throw new ForbiddenException('Organization membership required');

    const parsed = shareEventSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues);

    await this.meetingTrail.recordShareEvent({ meetingId, organizationId, user, ...parsed.data });
  }

  /**
   * Sends the recap the user wrote in the app's Share drawer as a branded
   * Collabute email, Reply-To the user, and adds it to the trail.
   */
  @Post(':meetingId/recap-email')
  @RequirePermissions(Permission.MEETING_VIEW)
  @HttpCode(HttpStatus.OK)
  async sendRecapEmail(
    @CurrentUser() user: RequestUser,
    @Param('meetingId') meetingId: string,
    @Body() body: unknown,
  ): Promise<SendRecapResult> {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) throw new ForbiddenException('Organization membership required');

    const parsed = recapEmailSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'RECAP_EMAIL_INVALID',
        message: describeRecapEmailError(parsed.error),
      });
    }

    return this.recapEmail.send({ meetingId, organizationId, user, ...parsed.data });
  }
}
