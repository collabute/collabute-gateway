import { Module, forwardRef } from '@nestjs/common';
import { InngestController } from './inngest.controller';
import { InngestService } from './inngest.service';
import { EmailSenderWorker } from '@/core/email/email-sender.worker';
import { SchedulesModule } from '@/product/schedules/schedules.module';

@Module({
  imports: [forwardRef(() => SchedulesModule)],
  controllers: [InngestController],
  providers: [InngestService, EmailSenderWorker],
  exports: [InngestService],
})
export class InngestModule {}
