import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { StartupGrantsService } from '@/product/startup-grants/startup-grants.service';
import { GRANT_DECISIONS } from '@/product/startup-grants/startup-grant-decision';
import { PlatformAdminGuard } from './platform-admin.guard';
import { PlatformAdminService } from './platform-admin.service';

const decisionSchema = z.object({
  decision: z.enum(GRANT_DECISIONS),
});

@Controller('api/platform-admin')
@UseGuards(PlatformAdminGuard)
export class PlatformAdminController {
  constructor(
    private readonly platformAdminService: PlatformAdminService,
    private readonly startupGrantsService: StartupGrantsService,
  ) {}

  @Get('overview')
  overview() {
    return this.platformAdminService.overview();
  }

  @Post('applications/:id/decision')
  async decideApplication(@Param('id') id: string, @Body() body: unknown) {
    const parsed = decisionSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException('Choose approved or rejected.');
    }

    const application = await this.startupGrantsService.decideApplication(
      id,
      parsed.data.decision,
    );

    return {
      id: application.id,
      status: application.status,
      decidedAt: application.decidedAt?.toISOString() ?? null,
    };
  }
}
