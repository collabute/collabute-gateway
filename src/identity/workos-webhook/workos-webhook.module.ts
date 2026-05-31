import { Module } from '@nestjs/common';
import { AiModule } from '@/intelligence/ai/ai.module';
import { SessionModule } from '@/identity/session/session.module';
import { WorkosWebhookController } from './workos-webhook.controller';
import { WorkosWebhookService } from './workos-webhook.service';

@Module({
  imports: [SessionModule, AiModule],
  controllers: [WorkosWebhookController],
  providers: [WorkosWebhookService],
})
export class WorkosWebhookModule {}
