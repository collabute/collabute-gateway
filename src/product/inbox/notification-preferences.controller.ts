import { BadRequestException, Body, Controller, Get, Put } from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import {
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_DELIVERY_MODES,
  type NotificationCategory,
  type NotificationDeliveryMode,
} from '@/database/schema';
import type { RequestUser } from '@/identity/session/types';
import { NotificationPreferencesService } from './notification-preferences.service';

const updateNotificationPreferencesSchema = z.object({
  preferences: z.array(
    z.object({
      category: z.enum(NOTIFICATION_CATEGORIES),
      deliveryMode: z.enum(NOTIFICATION_DELIVERY_MODES),
    }),
  ),
});

@Controller('api/notification-preferences')
export class NotificationPreferencesController {
  constructor(private readonly preferences: NotificationPreferencesService) {}

  @Get()
  async list(@CurrentUser() user: RequestUser) {
    return this.preferences.list(user.id);
  }

  @Put()
  async update(@CurrentUser() user: RequestUser, @Body() body: unknown) {
    const parsed = updateNotificationPreferencesSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.errors);
    }

    return this.preferences.update(
      user.id,
      parsed.data.preferences.map((preference) => ({
        category: preference.category as NotificationCategory,
        deliveryMode: preference.deliveryMode as NotificationDeliveryMode,
      })),
    );
  }
}
