import { Module } from '@nestjs/common';
import { EmailModule } from '@/core/email/email.module';
import { InboxModule } from '@/product/inbox/inbox.module';
import { LifecycleNudgeController } from './lifecycle-nudge.controller';
import { LifecycleNudgeService } from './lifecycle-nudge.service';

@Module({
  imports: [EmailModule, InboxModule],
  controllers: [LifecycleNudgeController],
  providers: [LifecycleNudgeService],
})
export class LifecycleModule {}
