import {
  Controller,
  Get,
  Post,
  Delete,
  Body,
  Param,
  Query,
  Headers,
  HttpCode,
  HttpStatus,
  BadRequestException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@/config/config.service';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { Public } from '@/common/decorators/public.decorator';
import type { RequestUser } from '@/session/types';
import { InboxService } from './inbox.service';
import { markReadSchema, createNotificationSchema } from './inbox.types';

@Controller('api/inbox')
export class InboxController {
  constructor(
    private readonly inboxService: InboxService,
    private readonly configService: ConfigService,
  ) {}

  @Get()
  async list(
    @CurrentUser() user: RequestUser,
    @Query('unreadOnly') unreadOnly?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    const notifications = await this.inboxService.list({
      userId: user.id,
      unreadOnly: unreadOnly === 'true',
      limit: limit ? parseInt(limit, 10) : undefined,
      offset: offset ? parseInt(offset, 10) : undefined,
    });

    return { notifications };
  }

  @Get('unread-count')
  async getUnreadCount(@CurrentUser() user: RequestUser) {
    const count = await this.inboxService.getUnreadCount(user.id);
    return { count };
  }

  @Get(':id')
  async getById(@CurrentUser() user: RequestUser, @Param('id') notificationId: string) {
    const notification = await this.inboxService.getById(notificationId, user.id);

    if (!notification) {
      throw new NotFoundException('Notification not found');
    }

    return { notification };
  }

  @Post('mark-read')
  @HttpCode(HttpStatus.OK)
  async markAsRead(@CurrentUser() user: RequestUser, @Body() body: unknown) {
    const parsed = markReadSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.errors);
    }

    const updated = await this.inboxService.markAsRead(user.id, parsed.data.notificationIds);

    return { updated };
  }

  @Post('mark-all-read')
  @HttpCode(HttpStatus.OK)
  async markAllAsRead(@CurrentUser() user: RequestUser) {
    const updated = await this.inboxService.markAllAsRead(user.id);
    return { updated };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async delete(@CurrentUser() user: RequestUser, @Param('id') notificationId: string) {
    const deleted = await this.inboxService.delete(notificationId, user.id);

    if (!deleted) {
      throw new NotFoundException('Notification not found');
    }
  }

  /**
   * Internal endpoint for service-to-service notification creation.
   * Used by task service to create notifications after generating suggestions.
   * Protected by INTERNAL_SERVICE_KEY.
   */
  @Post('internal/create')
  @Public()
  @HttpCode(HttpStatus.CREATED)
  async createInternal(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Body() body: unknown,
  ) {
    const expectedKey = this.configService.get('INTERNAL_SERVICE_KEY');

    if (!expectedKey || !internalKey || internalKey !== expectedKey) {
      throw new UnauthorizedException('Invalid internal service key');
    }

    const parsed = createNotificationSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.errors);
    }

    const notification = await this.inboxService.create({
      userId: parsed.data.userId,
      organizationId: parsed.data.organizationId,
      type: parsed.data.type,
      title: parsed.data.title,
      description: parsed.data.description,
      sourceType: parsed.data.sourceType,
      sourceId: parsed.data.sourceId,
      actionUrl: parsed.data.actionUrl,
      metadata: parsed.data.metadata,
    });

    if (!notification) {
      return { skipped: true, reason: 'referenced_user_or_org_not_found' };
    }

    return { notification };
  }
}
