import { Module } from '@nestjs/common';
import { BillingController } from './billing.controller';
import { StripeWebhookController } from './stripe-webhook.controller';
import { BillingService } from './billing.service';
import { EntitlementService } from './entitlement.service';
import { EntitlementCacheService } from './entitlement-cache.service';
import { BillingMaintenanceService } from './billing-maintenance.service';
import { SessionModule } from '@/identity/session/session.module';
import { RoutingModule } from '@/edge/routing/routing.module';
import { EmailModule } from '@/core/email/email.module';

@Module({
  imports: [SessionModule, RoutingModule, EmailModule],
  controllers: [BillingController, StripeWebhookController],
  providers: [BillingService, EntitlementService, EntitlementCacheService, BillingMaintenanceService],
  exports: [BillingService, EntitlementService],
})
export class BillingModule {}
