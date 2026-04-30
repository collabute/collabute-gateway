import { type InferSelectModel } from 'drizzle-orm';
import { index, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { createId } from './utils';

export type WebsiteSignupDetectedPlatform =
  | 'mac'
  | 'windows'
  | 'linux'
  | 'ios'
  | 'android'
  | 'unknown';
export type WebsiteSignupRequestedPlatform = 'mac' | 'windows';

export const websiteSignupRecords = pgTable(
  'website_signup_records',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    email: text('email').notNull(),
    source: text('source').notNull(),
    detectedPlatform: text('detected_platform').notNull().$type<WebsiteSignupDetectedPlatform>(),
    requestedPlatform: text('requested_platform').notNull().$type<WebsiteSignupRequestedPlatform>(),
    pageUrl: text('page_url'),
    referrer: text('referrer'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => ({
    emailUidx: uniqueIndex('website_signup_records_email_uidx').on(table.email),
    sourceIdx: index('website_signup_records_source_idx').on(table.source),
    detectedPlatformIdx: index('website_signup_records_detected_platform_idx').on(
      table.detectedPlatform,
    ),
    requestedPlatformIdx: index('website_signup_records_requested_platform_idx').on(
      table.requestedPlatform,
    ),
    createdAtIdx: index('website_signup_records_created_at_idx').on(table.createdAt),
  }),
);

export type WebsiteSignupRecord = InferSelectModel<typeof websiteSignupRecords>;
