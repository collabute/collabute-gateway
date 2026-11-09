import { Module } from '@nestjs/common';
import { AffiliatesModule } from '@/commerce/affiliates/affiliates.module';
import { BillingModule } from '@/commerce/billing/billing.module';
import { ReferralModule } from '@/commerce/referral/referral.module';
import { FlowController } from './flow.controller';
import { FlowActivationService } from './flow-activation.service';
import { PerksController, SwitchRequestsAdminController, SwitchRequestsController } from './growth.controllers';
import { PerksService } from './perks.service';
import { SwitchRequestsService } from './switch-requests.service';

/** Usage-gated referral gifts and bounties (2,000 Flow words), the /switch offer and perk codes. */
@Module({
  imports: [BillingModule, ReferralModule, AffiliatesModule],
  controllers: [FlowController, SwitchRequestsController, SwitchRequestsAdminController, PerksController],
  providers: [FlowActivationService, SwitchRequestsService, PerksService],
})
export class GrowthModule {}
