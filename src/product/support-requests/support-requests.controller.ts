import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import { Public } from '@/core/common/decorators/public.decorator';
import type { RequestUser } from '@/identity/session/types';
import { PlatformAdminGuard } from '@/product/platform-admin/platform-admin.guard';
import { SupportRequestsService } from './support-requests.service';
import { createSupportRequestSchema, supportReplySchema } from './support-requests.types';

@Controller('api/support-requests')
export class SupportRequestsController {
  constructor(private readonly supportRequestsService: SupportRequestsService) {}

  @Post()
  @Public()
  @HttpCode(HttpStatus.CREATED)
  async create(@Body() body: unknown) {
    const parsed = createSupportRequestSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException('Please provide valid request details.');
    }

    await this.supportRequestsService.createRequest(parsed.data);
    return { success: true };
  }
}

@Controller('api/platform-admin/support-requests')
@UseGuards(PlatformAdminGuard)
export class SupportRequestsAdminController {
  constructor(private readonly supportRequestsService: SupportRequestsService) {}

  @Get()
  overview() {
    return this.supportRequestsService.adminOverview();
  }

  @Post(':id/reply')
  @HttpCode(HttpStatus.OK)
  reply(@Param('id') id: string, @Body() body: unknown, @CurrentUser() user: RequestUser) {
    const parsed = supportReplySchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException('Write a reply first.');
    }

    return this.supportRequestsService.reply(id, parsed.data.message, user.email);
  }
}
