import { Module } from '@nestjs/common';
import { OnboardingController } from './onboarding.controller';
import { OnboardingService } from './onboarding.service';
import { SessionModule } from '@/session/session.module';
import { ReferralModule } from '@/referral/referral.module';
import { AiModule } from '@/ai/ai.module';
import { EmailDomainService } from '@/auth/email-domain.service';
import { ResendModule } from '@/resend/resend.module';

@Module({
  imports: [SessionModule, ReferralModule, AiModule, ResendModule],
  controllers: [OnboardingController],
  providers: [OnboardingService, EmailDomainService],
  exports: [OnboardingService],
})
export class OnboardingModule {}
