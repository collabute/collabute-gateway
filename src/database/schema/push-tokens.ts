import { relations, type InferSelectModel } from 'drizzle-orm';
import { pgTable, text, timestamp, index, uniqueIndex } from 'drizzle-orm/pg-core';
import { createId } from './utils';
import { user } from './auth';

/**
 * Registered push-notification devices per user.
 *
 * One row per (user, platform, device token). A device is unique by its
 * APNs/FCM token string. When a user signs out on a device the row is
 * deleted; when iOS re-issues a token after refresh, we upsert on `token`.
 */
export const pushToken = pgTable(
  'push_token',
  {
    id: text('id').primaryKey().$defaultFn(() => createId()),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    token: text('token').notNull(),
    platform: text('platform').notNull(), // 'ios' | 'android'
    bundleId: text('bundle_id').notNull(),
    appVersion: text('app_version'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at')
      .defaultNow()
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => ({
    uniqueToken: uniqueIndex('push_token_token_idx').on(table.token),
    userIdx: index('push_token_user_idx').on(table.userId),
  }),
);

export const pushTokenRelations = relations(pushToken, ({ one }) => ({
  user: one(user, { fields: [pushToken.userId], references: [user.id] }),
}));

export type PushToken = InferSelectModel<typeof pushToken>;
