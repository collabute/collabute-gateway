import { pgTable, text, timestamp, index, unique, integer, boolean } from 'drizzle-orm/pg-core';
import { relations, type InferSelectModel } from 'drizzle-orm';
import { createId } from './utils';
import { user, organization } from './auth';
import { meetings } from './meetings';
import { tasks } from './tasks';
import { calendarEvents } from './calendar';

/**
 * User-level folders for organizing data
 * Items can belong to multiple folders (tag-like behavior)
 */
export const folders = pgTable(
  'folders',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    name: text('name').notNull(),
    color: text('color').notNull().default('#3B82F6'),
    icon: text('icon'),
    sortOrder: integer('sort_order').notNull().default(0),
    pinned: boolean('pinned').notNull().default(false),
    /** Guidance the chat agent follows for anything in this folder. */
    instructions: text('instructions'),

    userId: text('user_id').notNull(),
    organizationId: text('organization_id').notNull(),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => ({
    organizationIdIdx: index('folders_organization_id_idx').on(table.organizationId),
    userNameUnique: unique('folders_user_name_unique').on(table.userId, table.name),
    userSortOrderIdx: index('folders_user_sort_order_idx').on(table.userId, table.sortOrder),
  }),
);

export const foldersRelations = relations(folders, ({ one, many }) => ({
  user: one(user, {
    fields: [folders.userId],
    references: [user.id],
  }),
  organization: one(organization, {
    fields: [folders.organizationId],
    references: [organization.id],
  }),
  folderMeetings: many(folderMeetings),
  folderTasks: many(folderTasks),
  folderCalendarEvents: many(folderCalendarEvents),
}));

/**
 * Junction table: folders <-> meetings (many-to-many)
 */
export const folderMeetings = pgTable(
  'folder_meetings',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    folderId: text('folder_id')
      .notNull()
      .references(() => folders.id, { onDelete: 'cascade' }),
    meetingId: text('meeting_id')
      .notNull()
      .references(() => meetings.id, { onDelete: 'cascade' }),
    addedAt: timestamp('added_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    folderIdIdx: index('folder_meetings_folder_id_idx').on(table.folderId),
    meetingIdIdx: index('folder_meetings_meeting_id_idx').on(table.meetingId),
    folderMeetingUnique: unique('folder_meetings_unique').on(table.folderId, table.meetingId),
  }),
);

export const folderMeetingsRelations = relations(folderMeetings, ({ one }) => ({
  folder: one(folders, {
    fields: [folderMeetings.folderId],
    references: [folders.id],
  }),
  meeting: one(meetings, {
    fields: [folderMeetings.meetingId],
    references: [meetings.id],
  }),
}));

/**
 * Junction table: folders <-> tasks (many-to-many)
 */
export const folderTasks = pgTable(
  'folder_tasks',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    folderId: text('folder_id')
      .notNull()
      .references(() => folders.id, { onDelete: 'cascade' }),
    taskId: text('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    addedAt: timestamp('added_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    folderIdIdx: index('folder_tasks_folder_id_idx').on(table.folderId),
    taskIdIdx: index('folder_tasks_task_id_idx').on(table.taskId),
    folderTaskUnique: unique('folder_tasks_unique').on(table.folderId, table.taskId),
  }),
);

export const folderTasksRelations = relations(folderTasks, ({ one }) => ({
  folder: one(folders, {
    fields: [folderTasks.folderId],
    references: [folders.id],
  }),
  task: one(tasks, {
    fields: [folderTasks.taskId],
    references: [tasks.id],
  }),
}));

/**
 * Junction table: folders <-> calendar_events (many-to-many)
 */
export const folderCalendarEvents = pgTable(
  'folder_calendar_events',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    folderId: text('folder_id')
      .notNull()
      .references(() => folders.id, { onDelete: 'cascade' }),
    calendarEventId: text('calendar_event_id')
      .notNull()
      .references(() => calendarEvents.id, { onDelete: 'cascade' }),
    addedAt: timestamp('added_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    folderIdIdx: index('folder_calendar_events_folder_id_idx').on(table.folderId),
    calendarEventIdIdx: index('folder_calendar_events_event_id_idx').on(table.calendarEventId),
    folderEventUnique: unique('folder_calendar_events_unique').on(
      table.folderId,
      table.calendarEventId,
    ),
  }),
);

export const folderCalendarEventsRelations = relations(folderCalendarEvents, ({ one }) => ({
  folder: one(folders, {
    fields: [folderCalendarEvents.folderId],
    references: [folders.id],
  }),
  calendarEvent: one(calendarEvents, {
    fields: [folderCalendarEvents.calendarEventId],
    references: [calendarEvents.id],
  }),
}));

// Types
export type Folder = InferSelectModel<typeof folders>;
export type FolderMeeting = InferSelectModel<typeof folderMeetings>;
export type FolderTask = InferSelectModel<typeof folderTasks>;
export type FolderCalendarEvent = InferSelectModel<typeof folderCalendarEvents>;
