import { Module } from '@nestjs/common';
import { AiModule } from '@/intelligence/ai/ai.module';
import { SessionModule } from '@/identity/session/session.module';
import { BillingModule } from '@/commerce/billing/billing.module';
import { AgentAccessModule } from '@/agent/agent-access/agent-access.module';
import { WorkosWebhookController } from './workos-webhook.controller';
import { WorkosWebhookService } from './workos-webhook.service';

@Module({
  imports: [SessionModule, AiModule, BillingModule, AgentAccessModule],
  controllers: [WorkosWebhookController],
  providers: [WorkosWebhookService],
})
export class WorkosWebhookModule {}
