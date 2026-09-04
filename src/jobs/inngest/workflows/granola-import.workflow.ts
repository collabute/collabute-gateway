import type { GranolaService } from '@/integrations/granola/granola.service';
import { inngest } from '../inngest.client';
import {
  GRANOLA_IMPORT_REQUESTED_EVENT,
  type GranolaImportEventData,
  type InngestStep,
} from '../inngest.types';

/** Notes per step. Each note costs one Granola GET plus one embedding round. */
const BATCH_SIZE = 20;
/** Inngest caps a run at 1000 steps; leave headroom for collect/finalize. */
const MAX_BATCHES = 900;

export interface GranolaImportWorkflowDependencies {
  granolaService: GranolaService;
}

/**
 * Drives one Granola → company brain import. Every step is idempotent on the
 * job row, so retries and desktop disconnects cannot double-ingest a note.
 */
export function createGranolaImportWorkflow(deps: GranolaImportWorkflowDependencies) {
  return inngest.createFunction(
    {
      id: 'granola-import',
      name: 'Import Granola notes into company brain',
      retries: 2,
      concurrency: { key: 'event.data.jobId', limit: 1 },
      onFailure: async ({
        event,
      }: {
        event: { data: { event: { data: GranolaImportEventData } } };
      }) => {
        await deps.granolaService.failJob(
          event.data.event.data.jobId,
          'Import stopped after repeated errors. Start it again to resume remaining notes.',
        );
      },
    },
    { event: GRANOLA_IMPORT_REQUESTED_EVENT },
    async ({
      event,
      step,
    }: {
      event: { name: typeof GRANOLA_IMPORT_REQUESTED_EVENT; data: GranolaImportEventData };
      step: InngestStep;
    }) => {
      const { jobId } = event.data;

      await step.run('mark-running', () => deps.granolaService.markRunning(jobId));
      const { total } = await step.run('collect-notes', () =>
        deps.granolaService.collectRemaining(jobId),
      );

      let processed = 0;
      for (let batch = 0; batch < MAX_BATCHES; batch += 1) {
        const progress = await step.run(`ingest-batch-${batch}`, () =>
          deps.granolaService.ingestNextBatch(jobId, BATCH_SIZE),
        );
        processed += progress.processed;
        if (progress.remaining === 0) break;
      }

      await step.run('finalize', () => deps.granolaService.finalizeJob(jobId));
      return { jobId, total, processed };
    },
  );
}
