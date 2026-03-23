import { Module } from '@nestjs/common';
import { AiModule } from '@/ai/ai.module';
import { AuthController } from './auth.controller';
import { AuthActionsController } from './auth-actions.controller';
import { InternalAuthController } from './internal-auth.controller';
import { OAuthCallbackController } from './oauth-callback.controller';
import { EmailDomainService } from './email-domain.service';
import { ConfigModule } from '@/config/config.module';
import { SessionModule } from '@/session/session.module';
import { OnboardingModule } from '@/onboarding/onboarding.module';

@Module({
  imports: [ConfigModule, SessionModule, OnboardingModule, AiModule],
  controllers: [
    AuthController,
    AuthActionsController,
    InternalAuthController,
    OAuthCallbackController,
  ],
  providers: [EmailDomainService],
})
export class AuthModule {}
