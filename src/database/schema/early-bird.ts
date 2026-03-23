import { type InferSelectModel } from 'drizzle-orm';
import { index, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { createId } from './utils';

export type EarlyBirdRequestedPlatform = 'windows';
export type EarlyBirdDetectedPlatform = 'mac' | 'windows' | 'linux' | 'ios' | 'android' | 'unknown';

export const earlyBirdSignups = pgTable(
  'early_bird_signups',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    email: text('email').notNull(),
    requestedPlatform: text('requested_platform').notNull().$type<EarlyBirdRequestedPlatform>(),
    detectedPlatform: text('detected_platform').notNull().$type<EarlyBirdDetectedPlatform>(),
    source: text('source').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => ({
    emailUidx: uniqueIndex('early_bird_signups_email_uidx').on(table.email),
    requestedPlatformIdx: index('early_bird_signups_requested_platform_idx').on(
      table.requestedPlatform,
    ),
    detectedPlatformIdx: index('early_bird_signups_detected_platform_idx').on(
      table.detectedPlatform,
    ),
    sourceIdx: index('early_bird_signups_source_idx').on(table.source),
    createdAtIdx: index('early_bird_signups_created_at_idx').on(table.createdAt),
  }),
);

export type EarlyBirdSignup = InferSelectModel<typeof earlyBirdSignups>;
