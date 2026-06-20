import { BadRequestException, Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import {
  notificationPreferences,
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_DELIVERY_MODES,
  type NotificationCategory,
  type NotificationDeliveryMode,
} from '@/database/schema';

export interface NotificationPreferenceResponse {
  category: NotificationCategory;
  deliveryMode: NotificationDeliveryMode;
  updatedAt: string | null;
}

export interface NotificationPreferencesResponse {
  preferences: NotificationPreferenceResponse[];
}

export interface UpdateNotificationPreferenceInput {
  category: NotificationCategory;
  deliveryMode: NotificationDeliveryMode;
}

export const DEFAULT_NOTIFICATION_DELIVERY_MODE: NotificationDeliveryMode = 'IMMEDIATE';

@Injectable()
export class NotificationPreferencesService {
  constructor(private readonly drizzle: DrizzleService) {}

  async list(userId: string): Promise<NotificationPreferencesResponse> {
    const rows = await this.drizzle.db
      .select({
        category: notificationPreferences.category,
        deliveryMode: notificationPreferences.deliveryMode,
        updatedAt: notificationPreferences.updatedAt,
      })
      .from(notificationPreferences)
      .where(eq(notificationPreferences.userId, userId));

    const existing = new Map(rows.map((row) => [row.category, row]));

    return {
      preferences: NOTIFICATION_CATEGORIES.map((category) => {
        const row = existing.get(category);
        return normalizePreferenceResponse({
          category,
          deliveryMode: row?.deliveryMode,
          updatedAt: row?.updatedAt ?? null,
        });
      }),
    };
  }

  async update(
    userId: string,
    updates: UpdateNotificationPreferenceInput[],
  ): Promise<NotificationPreferencesResponse> {
    if (updates.length === 0) {
      return this.list(userId);
    }

    const seen = new Set<NotificationCategory>();
    const normalized = updates.map((update) => {
      if (!isNotificationCategory(update.category)) {
        throw new BadRequestException(`Invalid notification category: ${update.category}`);
      }
      if (!isNotificationDeliveryMode(update.deliveryMode)) {
        throw new BadRequestException(`Invalid notification delivery mode: ${update.deliveryMode}`);
      }
      if (seen.has(update.category)) {
        throw new BadRequestException(`Duplicate notification category: ${update.category}`);
      }
      seen.add(update.category);
      return update;
    });

    for (const update of normalized) {
      await this.drizzle.db
        .insert(notificationPreferences)
        .values({
          userId,
          category: update.category,
          deliveryMode: update.deliveryMode,
        })
        .onConflictDoUpdate({
          target: [notificationPreferences.userId, notificationPreferences.category],
          set: {
            deliveryMode: update.deliveryMode,
            updatedAt: new Date(),
          },
        });
    }

    return this.list(userId);
  }

  async getDeliveryMode(
    userId: string,
    category: NotificationCategory,
  ): Promise<NotificationDeliveryMode> {
    const [row] = await this.drizzle.db
      .select({ deliveryMode: notificationPreferences.deliveryMode })
      .from(notificationPreferences)
      .where(
        and(eq(notificationPreferences.userId, userId), eq(notificationPreferences.category, category)),
      )
      .limit(1);

    if (row && isNotificationDeliveryMode(row.deliveryMode)) {
      return row.deliveryMode;
    }

    const listed = await this.list(userId);
    return (
      listed.preferences.find((preference) => preference.category === category)?.deliveryMode ??
      DEFAULT_NOTIFICATION_DELIVERY_MODE
    );
  }
}

export function isNotificationCategory(value: unknown): value is NotificationCategory {
  return typeof value === 'string' && NOTIFICATION_CATEGORIES.includes(value as NotificationCategory);
}

export function isNotificationDeliveryMode(value: unknown): value is NotificationDeliveryMode {
  return (
    typeof value === 'string' &&
    NOTIFICATION_DELIVERY_MODES.includes(value as NotificationDeliveryMode)
  );
}

function normalizePreferenceResponse(input: {
  category: unknown;
  deliveryMode: unknown;
  updatedAt: Date | string | null;
}): NotificationPreferenceResponse {
  const category = isNotificationCategory(input.category)
    ? input.category
    : NOTIFICATION_CATEGORIES[0];
  const deliveryMode = isNotificationDeliveryMode(input.deliveryMode)
    ? input.deliveryMode
    : DEFAULT_NOTIFICATION_DELIVERY_MODE;

  return {
    category,
    deliveryMode,
    updatedAt:
      input.updatedAt instanceof Date
        ? input.updatedAt.toISOString()
        : typeof input.updatedAt === 'string'
          ? input.updatedAt
          : null,
  };
}
