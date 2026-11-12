import { Module } from '@nestjs/common';
import { AffiliatesModule } from '@/commerce/affiliates/affiliates.module';
import { BillingModule } from '@/commerce/billing/billing.module';
import { ReferralModule } from '@/commerce/referral/referral.module';
import { StorageModule } from '@/core/storage/storage.module';
import { FlowController } from './flow.controller';
import { FlowActivationService } from './flow-activation.service';
import { FlowInsightsService } from './flow-insights.service';
import { FlowTeamUsageService } from './flow-team-usage.service';
import { GrowthMaintenanceService } from './growth-maintenance.service';
import {
  ObveeSharesController,
  PerksController,
  SwitchRequestsAdminController,
  SwitchRequestsController,
} from './growth.controllers';
import { ObveeSharesService } from './obvee-shares.service';
import { PerksService } from './perks.service';
import { SwitchRequestsService } from './switch-requests.service';

/** Usage-gated referral gifts and bounties (2,000 Flow words), /switch, perk codes, Obvee share links. */
@Module({
  imports: [BillingModule, ReferralModule, AffiliatesModule, StorageModule],
  controllers: [
    FlowController,
    SwitchRequestsController,
    SwitchRequestsAdminController,
    PerksController,
    ObveeSharesController,
  ],
  providers: [
    FlowActivationService,
    FlowInsightsService,
    FlowTeamUsageService,
    SwitchRequestsService,
    PerksService,
    ObveeSharesService,
    GrowthMaintenanceService,
  ],
})
export class GrowthModule {}
