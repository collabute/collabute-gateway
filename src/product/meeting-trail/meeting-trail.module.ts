import { Module } from '@nestjs/common';
import { ImplementationModule } from '@/implementation/implementation.module';
import { MeetingTrailController } from './meeting-trail.controller';
import { MeetingTrailService } from './meeting-trail.service';

@Module({
  imports: [ImplementationModule],
  controllers: [MeetingTrailController],
  providers: [MeetingTrailService],
})
export class MeetingTrailModule {}
