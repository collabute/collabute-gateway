import { pgEnum } from 'drizzle-orm/pg-core';

export const meetingSourceEnum = pgEnum('MeetingSource', ['MANUAL', 'GOOGLE_MEET', 'ZOOM']);

export const meetingStatusEnum = pgEnum('MeetingStatus', [
  'SCHEDULED',
  'IN_PROGRESS',
  'PROCESSING',
  'TRANSCRIPT_READY',
  'COMPLETED',
  'FAILED',
]);

export const taskStatusEnum = pgEnum('TaskStatus', [
  'PENDING',
  'IN_PROGRESS',
  'COMPLETED',
  'CANCELLED',
]);

export const taskPriorityEnum = pgEnum('TaskPriority', ['LOW', 'MEDIUM', 'HIGH', 'URGENT']);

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

export const emailLogStatusEnum = pgEnum('EmailLogStatus', ['PENDING', 'SENT', 'FAILED']);

export const audioChunkStatusEnum = pgEnum('AudioChunkStatus', [
  'RECEIVED',
  'PROCESSING',
  'TRANSCRIBED',
  'FAILED',
]);

export const linearSyncStatusEnum = pgEnum('LinearSyncStatus', ['PENDING', 'SYNCED', 'FAILED']);

// Task Provider enums (for multi-provider support)
export const taskProviderTypeEnum = pgEnum('TaskProviderType', [
  'LINEAR',
  'JIRA',
  'ASANA',
  'MONDAY',
]);

export const normalizedTaskStatusEnum = pgEnum('NormalizedTaskStatus', [
  'BACKLOG',
  'TODO',
  'IN_PROGRESS',
  'IN_REVIEW',
  'DONE',
  'CANCELLED',
]);

export const normalizedTaskPriorityEnum = pgEnum('NormalizedTaskPriority', [
  'NONE',
  'LOW',
  'MEDIUM',
  'HIGH',
  'URGENT',
]);

export const suggestionTypeEnum = pgEnum('SuggestionType', [
  'CREATE_TASK',
  'UPDATE_TASK',
  'CHANGE_STATUS',
  'CHANGE_PRIORITY',
  'UPDATE_DUE_DATE',
  'ASSIGN_TASK',
  'ADD_COMMENT',
  'LINK_TASKS',
]);

export const suggestionStatusEnum = pgEnum('SuggestionStatus', [
  'PENDING',
  'APPROVED',
  'REJECTED',
  'EXPIRED',
  'EXECUTED',
  'FAILED',
]);

// User inbox notification types
export const userNotificationTypeEnum = pgEnum('UserNotificationType', [
  'TASK_APPROVED',
  'TASK_UPDATED',
  'TASK_CREATED',
  'MEETING_COMPLETED',
  'TRANSCRIPT_READY',
  'SYNC_COMPLETED',
  'MEETING_STARTING_SOON',
  'ACTION_ITEM_DETECTED',
  'TASK_COMMENTED',
  'TASK_DUE_SOON',
  'TASK_OVERDUE',
  'INTEGRATION_CONNECTED',
  'INTEGRATION_DISCONNECTED',
  'UPGRADE_REQUESTED',
]);

export const NOTIFICATION_CATEGORIES = [
  'MEETING_SUMMARY',
  'TICKET_UPDATE',
  'BLOCKER_ALERT',
  'INTEGRATIONS',
] as const;

export const NOTIFICATION_DELIVERY_MODES = ['IMMEDIATE', 'BATCHED', 'OFF'] as const;

// Source type for notifications
export const notificationSourceTypeEnum = pgEnum('NotificationSourceType', [
  'MEETING',
  'SUGGESTION',
  'EXTERNAL_TASK',
  'SYSTEM',
]);

export const meetingQualityScoreEnum = pgEnum('MeetingQualityScore', [
  'productive',
  'moderate',
  'needs-attention',
]);

export const meetingModeEnum = pgEnum('MeetingMode', ['STANDARD', 'MEETING_ROOM']);

export const triageTierEnum = pgEnum('TriageTier', ['critical', 'should-do', 'nice-to-have']);

export const referralStatusEnum = pgEnum('ReferralStatus', [
  'PENDING',
  'ONBOARDED',
  'CONVERTED',
  'EXPIRED',
]);

export const creditTransactionTypeEnum = pgEnum('CreditTransactionType', [
  'REFERRAL_SIGNUP',
  'REFERRAL_CONVERSION',
  'INVITEE_BONUS',
  'MANUAL_ADJUSTMENT',
  'CREDIT_USED',
  'CREDIT_EXPIRED',
]);

// TypeScript types from enums
export type MeetingSource = (typeof meetingSourceEnum.enumValues)[number];
export type MeetingStatus = (typeof meetingStatusEnum.enumValues)[number];
export type TaskStatus = (typeof taskStatusEnum.enumValues)[number];
export type TaskPriority = (typeof taskPriorityEnum.enumValues)[number];
export type NotificationChannel = (typeof notificationChannelEnum.enumValues)[number];
export type NotificationStatus = (typeof notificationStatusEnum.enumValues)[number];
export type EmailLogStatus = (typeof emailLogStatusEnum.enumValues)[number];
export type AudioChunkStatus = (typeof audioChunkStatusEnum.enumValues)[number];
export type LinearSyncStatus = (typeof linearSyncStatusEnum.enumValues)[number];
export type TaskProviderType = (typeof taskProviderTypeEnum.enumValues)[number];
export type NormalizedTaskStatus = (typeof normalizedTaskStatusEnum.enumValues)[number];
export type NormalizedTaskPriority = (typeof normalizedTaskPriorityEnum.enumValues)[number];
export type SuggestionType = (typeof suggestionTypeEnum.enumValues)[number];
export type SuggestionStatus = (typeof suggestionStatusEnum.enumValues)[number];
export type UserNotificationType = (typeof userNotificationTypeEnum.enumValues)[number];
export type NotificationSourceType = (typeof notificationSourceTypeEnum.enumValues)[number];
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];
export type NotificationDeliveryMode = (typeof NOTIFICATION_DELIVERY_MODES)[number];
export type MeetingQualityScore = (typeof meetingQualityScoreEnum.enumValues)[number];
export type MeetingMode = (typeof meetingModeEnum.enumValues)[number];
export type TriageTier = (typeof triageTierEnum.enumValues)[number];
export type ReferralStatus = (typeof referralStatusEnum.enumValues)[number];
export type CreditTransactionType = (typeof creditTransactionTypeEnum.enumValues)[number];
