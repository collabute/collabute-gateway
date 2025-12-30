import { pgEnum } from 'drizzle-orm/pg-core';

export const meetingSourceEnum = pgEnum('MeetingSource', [
  'MANUAL',
  'GOOGLE_MEET',
  'ZOOM',
]);

export const meetingStatusEnum = pgEnum('MeetingStatus', [
  'SCHEDULED',
  'IN_PROGRESS',
  'PROCESSING',
  'COMPLETED',
  'FAILED',
]);

export const taskStatusEnum = pgEnum('TaskStatus', [
  'PENDING',
  'IN_PROGRESS',
  'COMPLETED',
  'CANCELLED',
]);

export const taskPriorityEnum = pgEnum('TaskPriority', [
  'LOW',
  'MEDIUM',
  'HIGH',
  'URGENT',
]);

export const notificationChannelEnum = pgEnum('NotificationChannel', [
  'SLACK_DM',
  'SLACK_CHANNEL',
  'EMAIL',
]);

export const notificationStatusEnum = pgEnum('NotificationStatus', [
  'PENDING',
  'SENT',
  'DELIVERED',
  'FAILED',
]);

export const audioChunkStatusEnum = pgEnum('AudioChunkStatus', [
  'RECEIVED',
  'PROCESSING',
  'TRANSCRIBED',
  'FAILED',
]);

export const linearSyncStatusEnum = pgEnum('LinearSyncStatus', [
  'PENDING',
  'SYNCED',
  'FAILED',
]);

// TypeScript types from enums
export type MeetingSource = (typeof meetingSourceEnum.enumValues)[number];
export type MeetingStatus = (typeof meetingStatusEnum.enumValues)[number];
export type TaskStatus = (typeof taskStatusEnum.enumValues)[number];
export type TaskPriority = (typeof taskPriorityEnum.enumValues)[number];
export type NotificationChannel =
  (typeof notificationChannelEnum.enumValues)[number];
export type NotificationStatus =
  (typeof notificationStatusEnum.enumValues)[number];
export type AudioChunkStatus = (typeof audioChunkStatusEnum.enumValues)[number];
export type LinearSyncStatus = (typeof linearSyncStatusEnum.enumValues)[number];
