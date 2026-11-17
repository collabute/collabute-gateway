import { Global, Module } from '@nestjs/common';
import { EmailAnalyticsService } from './analytics/email-analytics.service';
import { SesWebhookController, SNS_MESSAGE_VERIFIER } from './analytics/ses-webhook.controller';
import { SnsMessageVerifier } from './analytics/sns-message';
import { MailerService } from './mailer.service';

/**
 * Global so any feature module can send email without importing EmailModule,
 * which sits in a forwardRef cycle with InngestModule. Every send is recorded
 * for the admin email analytics, and SES events come back through the SES webhook.
 */
@Global()
@Module({
  controllers: [SesWebhookController],
  providers: [
    MailerService,
    EmailAnalyticsService,
    { provide: SNS_MESSAGE_VERIFIER, useValue: new SnsMessageVerifier() },
  ],
  exports: [MailerService, EmailAnalyticsService],
})
export class MailerModule {}
