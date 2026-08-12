import { Module, forwardRef } from '@nestjs/common';
import { InngestModule } from '@/jobs/inngest/inngest.module';
import { StorageModule } from '@/core/storage/storage.module';
import { SchedulesController } from './schedules.controller';
import { SchedulesService } from './schedules.service';
import { ScheduleIconService } from './schedule-icon.service';

@Module({
  imports: [forwardRef(() => InngestModule), StorageModule],
  controllers: [SchedulesController],
  providers: [SchedulesService, ScheduleIconService],
  exports: [SchedulesService, ScheduleIconService],
})
export class SchedulesModule {}
