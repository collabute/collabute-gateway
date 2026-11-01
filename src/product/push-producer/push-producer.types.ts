import { z } from 'zod';

/**
 * Generic push payload that callers hand to `PushProducerService.deliver`.
 * Platform-specific shaping happens in the client (APNs vs FCM later).
 */
export const pushIntentSchema = z.object({
  userId: z.string().min(1),
  title: z.string().min(1).max(256),
  body: z.string().min(1).max(1024),
  /** Short stable id for de-dup (e.g. notification:meeting:completed:<meetingId>). */
  collapseId: z.string().max(64).optional(),
  /** Deep-link + domain metadata surfaced to the client's `userInfo`. */
  userInfo: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
  /** Suggested type — shapes icon/color on the client. */
  type: z.enum([
    'inbox',
    'meeting_ready',
    'meeting_share_ready',
    'task_extracted',
    'task_updated',
    'calendar_reminder',
    'mention',
  ]).optional(),
  /** Optional badge count to set on the app icon. */
  badge: z.number().int().min(0).max(999).optional(),
  /** `.caf` filename or 'default'; if omitted APNs picks the default sound. */
  sound: z.string().max(64).optional(),
  /** Thread id for iOS notification grouping. */
  threadId: z.string().max(64).optional(),
  /** iOS interruption level; 'time-sensitive' etc. */
  interruptionLevel: z.enum(['active', 'time-sensitive', 'passive', 'critical']).optional(),
});

export type PushIntent = z.infer<typeof pushIntentSchema>;

/**
 * Summary returned by `deliver()` so callers can log outcomes and tests can
 * assert on dead-token cleanup.
 */
export interface DeliverySummary {
  delivered: number;
  invalidTokensRemoved: number;
  transientFailures: number;
  configErrors: number;
  skippedNoTokens: boolean;
  skippedDisabled: boolean;
}
