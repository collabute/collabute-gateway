import { inngest } from '../inngest.client';
import type { InngestStep, ScheduleIconGenerateEventData } from '../inngest.types';
import type { ScheduleIconService } from '@/product/schedules/schedule-icon.service';

export interface ScheduleIconWorkflowDependencies {
  scheduleIconService: ScheduleIconService;
}

/**
 * Async schedule icon generation after create.
 * Soft-fails inside ScheduleIconService — never fails schedule creation.
 */
export function createScheduleIconGenerateWorkflow(
  deps: ScheduleIconWorkflowDependencies,
) {
  return inngest.createFunction(
    {
      id: 'schedule-icon-generate',
      name: 'Generate Schedule Icon',
      retries: 2,
      concurrency: {
        key: 'event.data.scheduleId',
        limit: 1,
      },
    },
    { event: 'schedule.icon.generate' },
    async ({
      event,
      step,
    }: {
      event: { name: 'schedule.icon.generate'; data: ScheduleIconGenerateEventData };
      step: InngestStep;
    }) => {
      const { scheduleId, organizationId, name, prompt, kind } = event.data;

      const iconUrl = await step.run('generate-and-attach', async () => {
        return deps.scheduleIconService.generateAndAttachIcon({
          scheduleId,
          organizationId,
          name,
          prompt,
          kind,
        });
      });

      return {
        ok: Boolean(iconUrl),
        scheduleId,
        iconUrl,
      };
    },
  );
}
