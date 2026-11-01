import { Module } from '@nestjs/common';
import { BillingController } from './billing.controller';
import { StripeWebhookController } from './stripe-webhook.controller';
import { BillingService } from './billing.service';
import { EntitlementService } from './entitlement.service';
import { EntitlementCacheService } from './entitlement-cache.service';
import { BillingMaintenanceService } from './billing-maintenance.service';
import { UpgradeRequestService } from './upgrade-request.service';
import { UpgradeRequestDeliveryStore } from './upgrade-request-delivery.store';
import { PersonalBillingStore } from './personal-billing.store';
import { PersonalBillingService } from './personal-billing.service';
import { SessionModule } from '@/identity/session/session.module';
import { RoutingModule } from '@/edge/routing/routing.module';
import { EmailModule } from '@/core/email/email.module';
import { AffiliatesModule } from '@/commerce/affiliates/affiliates.module';

@Module({
  imports: [SessionModule, RoutingModule, EmailModule, AffiliatesModule],
  controllers: [BillingController, StripeWebhookController],
  providers: [
    BillingService,
    EntitlementService,
    EntitlementCacheService,
    BillingMaintenanceService,
    UpgradeRequestService,
    UpgradeRequestDeliveryStore,
    PersonalBillingStore,
    PersonalBillingService,
  ],
  exports: [BillingService, EntitlementService, PersonalBillingService],
})
export class BillingModule {}
