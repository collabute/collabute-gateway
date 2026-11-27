import { Module } from '@nestjs/common';
import { ImplementationModule } from '@/implementation/implementation.module';
import { MeetingTrailController } from './meeting-trail.controller';
import { MeetingRecapEmailService } from './meeting-recap-email.service';
import { MeetingTrailService } from './meeting-trail.service';

@Module({
  imports: [ImplementationModule],
  controllers: [MeetingTrailController],
  providers: [MeetingTrailService, MeetingRecapEmailService],
})
export class MeetingTrailModule {}
