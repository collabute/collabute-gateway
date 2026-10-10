import type { ImplementationStatusService } from '@/implementation/implementation-status.service';
import type { PullRequestTrackerService } from '@/implementation/pull-request-tracker.service';
import { inngest } from '../inngest.client';
import { IMPLEMENTATION_STATUS_POLL_CRON, type InngestStep } from '../inngest.types';

export interface ImplementationStatusPollWorkflowDependencies {
  statusService: ImplementationStatusService;
  pullRequests: PullRequestTrackerService;
}

export function createImplementationStatusPollWorkflow(
  deps: ImplementationStatusPollWorkflowDependencies,
) {
  return inngest.createFunction(
    {
      id: 'implementation-status-poll',
      name: 'Poll coding-agent implementation status',
      retries: 1,
      concurrency: { limit: 1 },
    },
    { cron: IMPLEMENTATION_STATUS_POLL_CRON },
    async ({ step }: { step: InngestStep }) => {
      const first = await step.run('poll-active-runs', () => deps.statusService.pollActiveRuns());
      await step.sleep('wait-30s', '30s');
      const second = await step.run('poll-active-runs-again', () =>
        deps.statusService.pollActiveRuns(),
      );
      // Catches merges and closes a missed webhook would leave unseen.
      const pullRequests = await step.run('refresh-pull-requests', () =>
        deps.pullRequests.refreshStale(),
      );
      return { first, second, pullRequests };
    },
  );
}
