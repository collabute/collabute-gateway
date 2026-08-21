import { Module, forwardRef } from '@nestjs/common';
import { InngestModule } from '@/jobs/inngest/inngest.module';
import { StorageModule } from '@/core/storage/storage.module';
import { EmailModule } from '@/core/email/email.module';
import { SchedulesController } from './schedules.controller';
import { SchedulesService } from './schedules.service';
import { ScheduleIconService } from './schedule-icon.service';

@Module({
  // EmailModule → InngestModule → SchedulesModule. An eager EmailModule import
  // is undefined on that path and crashes gateway + cron on boot.
  imports: [forwardRef(() => InngestModule), StorageModule, forwardRef(() => EmailModule)],
  controllers: [SchedulesController],
  providers: [SchedulesService, ScheduleIconService],
  exports: [SchedulesService, ScheduleIconService],
})
export class SchedulesModule {}
