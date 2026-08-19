import type { ImplementationLaunchService } from '@/implementation/implementation-launch.service';
import { inngest } from '../inngest.client';
import {
  IMPLEMENTATION_LAUNCH_EVENT,
  type ImplementationLaunchEventData,
  type InngestStep,
} from '../inngest.types';

export interface ImplementationLaunchWorkflowDependencies {
  launchService: ImplementationLaunchService;
}

export function createImplementationLaunchWorkflow(
  deps: ImplementationLaunchWorkflowDependencies,
) {
  return inngest.createFunction(
    {
      id: 'implementation-launch',
      name: 'Launch coding-agent implementation',
      retries: 2,
      concurrency: {
        key: 'event.data.proposalId',
        limit: 1,
      },
    },
    { event: IMPLEMENTATION_LAUNCH_EVENT },
    async ({
      event,
      step,
    }: {
      event: { name: typeof IMPLEMENTATION_LAUNCH_EVENT; data: ImplementationLaunchEventData };
      step: InngestStep;
    }) => {
      return step.run('launch-adapter', () =>
        deps.launchService.launchApprovedProposal({
          proposalId: event.data.proposalId,
          organizationId: event.data.organizationId,
        }),
      );
    },
  );
}
