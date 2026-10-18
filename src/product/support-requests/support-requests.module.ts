import { Module } from '@nestjs/common';
import {
  SupportRequestsAdminController,
  SupportRequestsController,
} from './support-requests.controller';
import { SupportRequestsService } from './support-requests.service';

@Module({
  controllers: [SupportRequestsController, SupportRequestsAdminController],
  providers: [SupportRequestsService],
})
export class SupportRequestsModule {}
