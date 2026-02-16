import { Module } from '@nestjs/common';
import { OnboardingController } from './onboarding.controller';
import { OnboardingService } from './onboarding.service';
import { SessionModule } from '@/session/session.module';
import { ReferralModule } from '@/referral/referral.module';

@Module({
  imports: [SessionModule, ReferralModule],
  controllers: [OnboardingController],
  providers: [OnboardingService],
  exports: [OnboardingService],
})
export class OnboardingModule {}
