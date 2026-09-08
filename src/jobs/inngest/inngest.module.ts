import { Module, forwardRef } from '@nestjs/common';
import { EmailSenderWorker } from '@/core/email/email-sender.worker';
import { ImplementationModule } from '@/implementation/implementation.module';
import { GranolaModule } from '@/integrations/granola/granola.module';
import { SchedulesModule } from '@/product/schedules/schedules.module';
import { InngestController } from './inngest.controller';
import { InngestService } from './inngest.service';

@Module({
  imports: [
    forwardRef(() => SchedulesModule),
    forwardRef(() => ImplementationModule),
    forwardRef(() => GranolaModule),
  ],
  controllers: [InngestController],
  providers: [InngestService, EmailSenderWorker],
  exports: [InngestService],
})
export class InngestModule {}
