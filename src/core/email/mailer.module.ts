import { Global, Module } from '@nestjs/common';
import { MailerService } from './mailer.service';

/**
 * Global so any feature module can send email without importing EmailModule,
 * which sits in a forwardRef cycle with InngestModule.
 */
@Global()
@Module({
  providers: [MailerService],
  exports: [MailerService],
})
export class MailerModule {}
