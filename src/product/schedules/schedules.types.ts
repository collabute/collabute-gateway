import { z } from 'zod';

export const scheduleKindSchema = z.enum(['ONE_SHOT', 'RECURRING']);
export const scheduleStatusSchema = z.enum(['active', 'paused', 'completed', 'failed']);
export const scheduleSourceSchema = z.enum(['chat', 'meeting', 'manual']);
export const scheduleTrustModeSchema = z.enum([
  'ask_first',
  'confirm_preview',
  'auto_execute',
]);

export const scheduleSpecSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('once'),
    runAt: z.string().datetime({ offset: true }).or(z.string().min(1)),
  }),
  z.object({
    type: z.literal('cron'),
    expression: z.string().min(1).max(120),
  }),
  z.object({
    type: z.literal('rrule'),
    rrule: z.string().min(1).max(500),
  }),
]);

export const scheduleDeadlineSpecSchema = z.object({
  type: z.enum(['absolute', 'offset_hours']),
  value: z.union([z.string(), z.number()]),
});

export const scheduleDeliverySchema = z.object({
  inbox: z.boolean().optional(),
  email: z.boolean().optional(),
  slack: z.boolean().optional(),
  imessage: z.boolean().optional(),
});

export const updateScheduleIconSchema = z.object({
  iconUrl: z.string().url().min(1).max(2000),
});

export const scheduleContextSchema = z.object({
  teamId: z.string().nullable().optional(),
  projectId: z.string().nullable().optional(),
  meetingId: z.string().nullable().optional(),
  taskIds: z.array(z.string()).optional(),
  integrationFilters: z.array(z.string()).optional(),
  routineId: z.string().min(1).max(80).nullable().optional(),
});

export const createScheduleSchema = z.object({
  kind: scheduleKindSchema,
  name: z.string().min(1).max(200),
  prompt: z.string().min(1).max(8000),
  timezone: z.string().min(1).max(80).default('UTC'),
  scheduleSpec: scheduleSpecSchema,
  deadlineSpec: scheduleDeadlineSpecSchema.nullable().optional(),
  trustMode: scheduleTrustModeSchema.optional(),
  delivery: scheduleDeliverySchema.optional(),
  context: scheduleContextSchema.nullable().optional(),
  source: scheduleSourceSchema.optional(),
  sourceMeetingId: z.string().nullable().optional(),
  status: scheduleStatusSchema.optional(),
});

export const updateScheduleSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  prompt: z.string().min(1).max(8000).optional(),
  timezone: z.string().min(1).max(80).optional(),
  scheduleSpec: scheduleSpecSchema.optional(),
  deadlineSpec: scheduleDeadlineSpecSchema.nullable().optional(),
  trustMode: scheduleTrustModeSchema.optional(),
  delivery: scheduleDeliverySchema.optional(),
  context: scheduleContextSchema.nullable().optional(),
  status: scheduleStatusSchema.optional(),
});

export const completeScheduleRunSchema = z.object({
  status: z.enum(['completed', 'failed', 'partial']),
  output: z.record(z.string(), z.unknown()).nullable().optional(),
  steps: z.array(z.unknown()).optional(),
  error: z.string().nullable().optional(),
});

export const deliverScheduleEmailSchema = z.object({
  userId: z.string().min(1),
  organizationId: z.string().min(1),
  scheduleId: z.string().min(1),
  runId: z.string().min(1),
  status: z.enum(['completed', 'failed']),
  title: z.string().min(1).max(300),
  description: z.string().max(4000).optional(),
  // Optional so older meeting-service builds keep working.
  scheduleName: z.string().min(1).max(200).optional(),
  timezone: z.string().min(1).max(80).optional(),
  recurring: z.boolean().optional(),
});

export type CreateScheduleDto = z.infer<typeof createScheduleSchema>;
export type UpdateScheduleDto = z.infer<typeof updateScheduleSchema>;
export type CompleteScheduleRunDto = z.infer<typeof completeScheduleRunSchema>;
export type UpdateScheduleIconDto = z.infer<typeof updateScheduleIconSchema>;
export type DeliverScheduleEmailDto = z.infer<typeof deliverScheduleEmailSchema>;

export interface ScheduleResponse {
  id: string;
  organizationId: string;
  userId: string;
  kind: string;
  name: string;
  prompt: string;
  iconUrl: string | null;
  status: string;
  timezone: string;
  scheduleSpec: unknown;
  deadlineSpec: unknown;
  trustMode: string;
  delivery: unknown;
  context: unknown;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastRun?: ScheduleRunResponse | null;
  source: string;
  sourceMeetingId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ScheduleRunResponse {
  id: string;
  scheduleId: string;
  organizationId: string;
  userId: string;
  scheduledFor: string;
  status: string;
  startedAt: string | null;
  completedAt: string | null;
  deadlineAt: string | null;
  output: unknown;
  steps: unknown[];
  error: string | null;
  createdAt: string;
  updatedAt: string;
}
