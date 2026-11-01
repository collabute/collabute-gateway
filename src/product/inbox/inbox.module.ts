import { Module, forwardRef } from '@nestjs/common';
import { InboxController } from './inbox.controller';
import { InboxService } from './inbox.service';
import { AgentMessagesService } from './agent-messages.service';
import { PushProducerModule } from '@/product/push-producer/push-producer.module';
import { NotificationPreferencesController } from './notification-preferences.controller';
import { NotificationPreferencesService } from './notification-preferences.service';
import { NotificationDigestService } from './notification-digest.service';
import { EmailModule } from '@/core/email/email.module';
import { PreferenceController } from '@/core/email/preference.controller';

@Module({
  // EmailModule → InngestModule → ImplementationModule → InboxModule.
  // An eager EmailModule import is undefined on that path and crashes cron on boot.
  imports: [PushProducerModule, forwardRef(() => EmailModule)],
  controllers: [InboxController, NotificationPreferencesController, PreferenceController],
  providers: [
    InboxService,
    NotificationPreferencesService,
    NotificationDigestService,
    AgentMessagesService,
  ],
  exports: [InboxService, NotificationPreferencesService, AgentMessagesService],
})
export class InboxModule {}
