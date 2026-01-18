import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { InternalAuthController } from './internal-auth.controller';
import { OAuthCallbackController } from './oauth-callback.controller';
import { ConfigModule } from '@/config/config.module';
import { SessionModule } from '@/session/session.module';

@Module({
  imports: [ConfigModule, SessionModule],
  controllers: [AuthController, InternalAuthController, OAuthCallbackController],
})
export class AuthModule {}
