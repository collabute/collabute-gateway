import { Module } from '@nestjs/common';
import { SessionModule } from '@/session/session.module';
import { WorkosWebhookController } from './workos-webhook.controller';
import { WorkosWebhookService } from './workos-webhook.service';

@Module({
  imports: [SessionModule],
  controllers: [WorkosWebhookController],
  providers: [WorkosWebhookService],
})
export class WorkosWebhookModule {}
