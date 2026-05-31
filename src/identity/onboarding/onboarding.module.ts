import { Module } from '@nestjs/common';
import { OnboardingController } from './onboarding.controller';
import { OnboardingService } from './onboarding.service';
import { SessionModule } from '@/identity/session/session.module';
import { ReferralModule } from '@/commerce/referral/referral.module';
import { AiModule } from '@/intelligence/ai/ai.module';
import { EmailDomainService } from '@/identity/auth/email-domain.service';
import { ResendModule } from '@/integrations/resend/resend.module';

@Module({
  imports: [SessionModule, ReferralModule, AiModule, ResendModule],
  controllers: [OnboardingController],
  providers: [OnboardingService, EmailDomainService],
  exports: [OnboardingService],
})
export class OnboardingModule {}
