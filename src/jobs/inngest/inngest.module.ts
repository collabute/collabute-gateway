import { Module } from '@nestjs/common';
import { InngestController } from './inngest.controller';
import { InngestService } from './inngest.service';
import { EmailSenderWorker } from '@/core/email/email-sender.worker';

@Module({
  controllers: [InngestController],
  providers: [InngestService, EmailSenderWorker],
  exports: [InngestService],
})
export class InngestModule {}
