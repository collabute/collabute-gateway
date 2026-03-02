import { Module } from '@nestjs/common';
import { OnboardingController } from './onboarding.controller';
import { OnboardingService } from './onboarding.service';
import { SessionModule } from '@/session/session.module';
import { ReferralModule } from '@/referral/referral.module';
import { AiModule } from '@/ai/ai.module';

@Module({
  imports: [SessionModule, ReferralModule, AiModule],
  controllers: [OnboardingController],
  providers: [OnboardingService],
  exports: [OnboardingService],
})
export class OnboardingModule {}
