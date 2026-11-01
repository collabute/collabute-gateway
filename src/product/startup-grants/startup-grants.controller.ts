import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  HttpCode,
  HttpStatus,
  Post,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import { Public } from '@/core/common/decorators/public.decorator';
import { Permission } from '@/identity/permissions/permissions.constants';
import { RequirePermissions } from '@/identity/permissions/permissions.guard';
import type { RequestUser } from '@/identity/session/types';
import { StartupGrantsService } from './startup-grants.service';
import { claimStartupGrantSchema, createStartupGrantSchema } from './startup-grants.types';

@Controller('api/startup-grants')
export class StartupGrantsController {
  constructor(private readonly startupGrantsService: StartupGrantsService) {}

  @Post()
  @Public()
  async createApplication(@Body() body: unknown, @Res({ passthrough: true }) response: Response) {
    const parsed = createStartupGrantSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues);
    }

    await this.startupGrantsService.createApplication(parsed.data);
    response.status(HttpStatus.CREATED);

    return { success: true };
  }

  @Post('claim')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.ORG_UPDATE)
  async claimGrant(@CurrentUser() user: RequestUser, @Body() body: unknown) {
    const parsed = claimStartupGrantSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues);
    }

    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new ForbiddenException('Organization membership required');
    }

    return this.startupGrantsService.claimGrant(user.id, organizationId, parsed.data.token);
  }
}
