import { Module } from '@nestjs/common';
import { DatabaseModule } from '@/database/database.module';
import { InboxModule } from '@/product/inbox/inbox.module';
import { IntegrationNotificationService } from './integration-notification.service';

@Module({
  imports: [DatabaseModule, InboxModule],
  providers: [IntegrationNotificationService],
  exports: [IntegrationNotificationService],
})
export class IntegrationNotificationModule {}
