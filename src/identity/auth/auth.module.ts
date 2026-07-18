import { Module } from '@nestjs/common';
import { AiModule } from '@/intelligence/ai/ai.module';
import { AuthController } from './auth.controller';
import { AuthActionsController } from './auth-actions.controller';
import { InternalAuthController } from './internal-auth.controller';
import { OAuthCallbackController } from './oauth-callback.controller';
import { EmailDomainService } from './email-domain.service';
import { ConfigModule } from '@/core/config/config.module';
import { SessionModule } from '@/identity/session/session.module';
import { OnboardingModule } from '@/identity/onboarding/onboarding.module';
import { RedisModule } from '@/core/redis/redis.module';
import { OAuthTransactionService } from './oauth-transaction.service';

@Module({
  imports: [ConfigModule, SessionModule, OnboardingModule, AiModule, RedisModule],
  controllers: [
    AuthController,
    AuthActionsController,
    InternalAuthController,
    OAuthCallbackController,
  ],
  providers: [EmailDomainService, OAuthTransactionService],
})
export class AuthModule {}
