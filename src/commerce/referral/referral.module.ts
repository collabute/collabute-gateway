import { Module } from '@nestjs/common';
import { SessionModule } from '@/identity/session/session.module';
import { RoutingModule } from '@/edge/routing/routing.module';
import { BillingModule } from '@/commerce/billing/billing.module';
import { ReferralController } from './referral.controller';
import { ReferralService } from './referral.service';

@Module({
  imports: [SessionModule, RoutingModule, BillingModule],
  controllers: [ReferralController],
  providers: [ReferralService],
  exports: [ReferralService],
})
export class ReferralModule {}
