import { Controller, All, Req, Res, Logger } from '@nestjs/common';
import { serve } from 'inngest/express';
import type { Request, Response } from 'express';
import { Public } from '@/core/common/decorators/public.decorator';
import { inngest } from './inngest.client';
import { EmailSenderWorker } from '@/core/email/email-sender.worker';
import { createEmailSendWorkflow } from './workflows/email-send.workflow';

@Controller('api/inngest')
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

  constructor(sender: EmailSenderWorker) {
    this.handler = serve({
      client: inngest,
      functions: [
        createEmailSendWorkflow({ sender }),
        // Gateway also defines feedback-processing / recommendation-generation /
        // integration-sync / webhook-lifecycle functions in `./inngest.functions.ts`,
        // but those need their own service dependencies wired in — out of scope
        // for email notifications. Add `...createInngestFunctions(deps)` here
        // once that's done separately.
      ],
    });
  }

  @Public()
  @All()
  async handleInngest(@Req() req: Request, @Res() res: Response): Promise<void> {
    this.logger.debug(`Inngest ${req.method} request received`);
    await this.handler(req, res);
  }
}
