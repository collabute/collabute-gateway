import { Injectable } from '@nestjs/common';
import { inngest } from './inngest.client';
import { IMPLEMENTATION_LAUNCH_EVENT, type InngestEvent } from './inngest.types';

const EXTERNAL_TASK_SYNC_REQUESTED = 'task-management/external-task-sync.requested';
const WEBHOOK_REGISTRATION_RETRY = 'webhook/registration-retry';

@Injectable()
export class InngestService {
  async send<TData extends Record<string, unknown> = Record<string, unknown>>(
    event: InngestEvent<TData>,
  ): Promise<void> {
    await inngest.send({
      name: event.name,
      data: event.data,
      ...(event.id ? { id: event.id } : {}),
    } as Parameters<typeof inngest.send>[0]);
  }

  async emitExternalTaskSyncRequested(input: {
    organizationId: string;
    providerType: 'LINEAR' | 'JIRA';
    fullSync?: boolean;
  }): Promise<void> {
    await this.send({
      name: EXTERNAL_TASK_SYNC_REQUESTED,
      data: {
        organizationId: input.organizationId,
        providerType: input.providerType,
        fullSync: input.fullSync ?? true,
      },
    });
  }

  async emitWebhookRegistrationRetry(input: {
    organizationId: string;
    providerType: 'LINEAR' | 'JIRA';
  }): Promise<void> {
    await this.send({
      name: WEBHOOK_REGISTRATION_RETRY,
      data: input,
    });
  }

  async emitScheduleTrigger(input: {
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
  }): Promise<void> {
    await this.send({
      name: 'schedule.trigger',
      data: input,
    });
  }

  async emitImplementationLaunchRequested(input: {
    proposalId: string;
    organizationId: string;
  }): Promise<void> {
    await this.send({
      id: `implementation-launch/${input.proposalId}`,
      name: IMPLEMENTATION_LAUNCH_EVENT,
      data: input,
    });
  }
}
