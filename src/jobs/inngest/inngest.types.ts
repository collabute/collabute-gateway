/**
 * Type definitions for Inngest step functions and events
 * These types match the Inngest SDK structure
 */

export interface InngestStep {
  run<T>(stepId: string, fn: () => Promise<T> | T): Promise<T>;
  sleep(stepId: string, duration: string): Promise<void>;
  sendEvent(
    stepId: string,
    events:
      | Array<{ name: string; data: Record<string, unknown> }>
      | { name: string; data: Record<string, unknown> },
  ): Promise<void>;
}

export interface InngestEvent<TData = Record<string, unknown>> {
  name: string;
  data: TData;
  id?: string;
  ts?: number;
}

export interface InngestEventHandler<TEventData = Record<string, unknown>> {
  (params: { event: InngestEvent<TEventData>; step: InngestStep }): Promise<unknown>;
}

// Event type definitions
export type FeedbackProcessEventData = {
  feedbackId: string;
  organizationId: string;
};

export type FeedbackBatchProcessEventData = {
  feedbackIds: string[];
  organizationId: string;
};

export type RecommendationGenerateEventData = {
  organizationId: string;
  triggeredBy?: string;
};

export type IntegrationSyncEventData = {
  integrationId: string;
  organizationId: string;
  fullSync?: boolean;
};

export type InsightsAggregateEventData = {
  feedbackId: string;
  organizationId: string;
};

export type WebhookRegistrationRetryEventData = {
  organizationId: string;
  providerType: 'LINEAR' | 'JIRA';
};

export type ScheduleTriggerEventData = {
  scheduleId: string;
  runId: string;
  organizationId: string;
  userId: string;
  kind: string;
  prompt: string;
  trustMode: string;
  delivery: unknown;
  context: unknown;
  deadlineAt: string | null;
  scheduledFor: string;
};

export type ScheduleIconGenerateEventData = {
  scheduleId: string;
  organizationId: string;
  name: string;
  prompt: string;
  kind: string;
};

export const IMPLEMENTATION_LAUNCH_EVENT = 'implementation/launch.requested';

export type ImplementationLaunchEventData = {
  proposalId: string;
  organizationId: string;
};

export const IMPLEMENTATION_STATUS_POLL_CRON = '* * * * *';

export const GRANOLA_IMPORT_REQUESTED_EVENT = 'granola/import.requested';

export const FOUNDER_OUTREACH_EVENT = 'lifecycle/founder-outreach.start';

export type GranolaImportEventData = {
  jobId: string;
  organizationId: string;
};
