import { Module } from '@nestjs/common';
import { BillingController } from './billing.controller';
import { StripeWebhookController } from './stripe-webhook.controller';
import { BillingService } from './billing.service';
import { SessionModule } from '@/session/session.module';
import { RoutingModule } from '@/routing/routing.module';

@Module({
  imports: [SessionModule, RoutingModule],
  controllers: [BillingController, StripeWebhookController],
  providers: [BillingService],
  exports: [BillingService],
})
export class BillingModule {}
