import { Controller, All, Req, Res, Logger } from '@nestjs/common';
import { serve } from 'inngest/express';
import type { Request, Response } from 'express';
import { Public } from '@/core/common/decorators/public.decorator';
import { EmailAnalyticsService } from '@/core/email/analytics/email-analytics.service';
import { EmailSenderWorker } from '@/core/email/email-sender.worker';
import { FounderOutreachService } from '@/core/email/founder-outreach.service';
import { ImplementationLaunchService } from '@/implementation/implementation-launch.service';
import { ImplementationStatusService } from '@/implementation/implementation-status.service';
import { PullRequestTrackerService } from '@/implementation/pull-request-tracker.service';
import { GranolaService } from '@/integrations/granola/granola.service';
import { ScheduleIconService } from '@/product/schedules/schedule-icon.service';
import { inngest } from './inngest.client';
import { INNGEST_GATEWAY_SERVE_PATH } from './inngest-sync';
import { createEmailBodyPurgeWorkflow } from './workflows/email-body-purge.workflow';
import { createEmailSendWorkflow } from './workflows/email-send.workflow';
import { createFounderOutreachWorkflow } from './workflows/founder-outreach.workflow';
import { createGranolaImportWorkflow } from './workflows/granola-import.workflow';
import { createImplementationLaunchWorkflow } from './workflows/implementation-launch.workflow';
import { createImplementationStatusPollWorkflow } from './workflows/implementation-status-poll.workflow';
import { createScheduleIconGenerateWorkflow } from './workflows/schedule-icon.workflow';

// NOTE: this is deliberately NOT `api/inngest` -- that path is proxied
// (via the `specialHandlers` "webhook" entry in
// `src/edge/routing/config/routes.json`) to meeting-service, which serves its
// own Inngest app. On AWS, meeting-service registers with the self-hosted
// Inngest server at its own internal URL (`INNGEST_SERVE_HOST`), and this app
// registers at the gateway's internal URL + `INNGEST_GATEWAY_SERVE_PATH`; both
// sync themselves on boot (see `inngest-sync.ts`) and the server re-syncs them
// every 60 seconds. Registering this controller at
// `api/inngest` would shadow that proxy with the gateway's own app/signing key.
@Controller(INNGEST_GATEWAY_SERVE_PATH)
export class InngestController {
  private readonly logger = new Logger(InngestController.name);
  // `serve()`'s own type declaration returns `any` deliberately (see
  // node_modules/inngest/express.d.ts) so that no required type match is
  // enforced between the express/vercel/etc. serve variants. Typing this
  // field as Express's `RequestHandler` re-imposes a 3-arg (req, res, next)
  // call signature that doesn't match how this handler is actually invoked
  // below (2 args) and fails `tsc` under `nest build`; mirror the sibling
  // services' pattern (collabute-task-management-service /
  // collabute-communication-service) of leaving it as `ReturnType<typeof serve>`.
  private readonly handler: ReturnType<typeof serve>;

  constructor(
    sender: EmailSenderWorker,
    founderOutreach: FounderOutreachService,
    scheduleIconService: ScheduleIconService,
    launchService: ImplementationLaunchService,
    statusService: ImplementationStatusService,
    granolaService: GranolaService,
    pullRequests: PullRequestTrackerService,
    emailAnalytics: EmailAnalyticsService,
  ) {
    this.handler = serve({
      client: inngest,
      functions: [
        createEmailSendWorkflow({ sender }),
        createFounderOutreachWorkflow({ founderOutreach }),
        createScheduleIconGenerateWorkflow({ scheduleIconService }),
        createImplementationLaunchWorkflow({ launchService }),
        createImplementationStatusPollWorkflow({ statusService, pullRequests }),
        createGranolaImportWorkflow({ granolaService }),
        createEmailBodyPurgeWorkflow({ analytics: emailAnalytics }),
        // Gateway also defines feedback-processing / recommendation-generation /
        // integration-sync / webhook-lifecycle functions in `./inngest.functions.ts`,
        // but those need their own service dependencies wired in — out of scope
        // for email notifications. Add `...createInngestFunctions(deps)` here
        // once that's done separately.
      ],
    });
  }

  // Only the methods Inngest's serve API actually handles (GET/POST/PUT) may
  // reach the handler; other verbs get a 405 (CVE-2026-42047 defense-in-depth
  // — see https://www.inngest.com/blog/cve-2026-42047). NOTE: this must be
  // @All() + an in-handler check — stacking @Get()/@Post()/@Put() overwrites
  // a single METHOD_METADATA value and registers only GET.
  @Public()
  @All()
  async handleInngest(@Req() req: Request, @Res() res: Response): Promise<void> {
    if (req.method !== 'GET' && req.method !== 'POST' && req.method !== 'PUT') {
      res.status(405).set('Allow', 'GET, POST, PUT').send('Method Not Allowed');
      return;
    }
    this.logger.debug(`Inngest ${req.method} request received`);
    await this.handler(req, res);
  }
}
