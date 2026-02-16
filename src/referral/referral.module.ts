import { Module } from '@nestjs/common';
import { SessionModule } from '@/session/session.module';
import { RoutingModule } from '@/routing/routing.module';
import { ReferralController } from './referral.controller';
import { ReferralService } from './referral.service';

@Module({
  imports: [SessionModule, RoutingModule],
  controllers: [ReferralController],
  providers: [ReferralService],
  exports: [ReferralService],
})
export class ReferralModule {}
