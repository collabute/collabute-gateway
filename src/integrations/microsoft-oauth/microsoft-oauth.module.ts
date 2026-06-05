import { Module } from '@nestjs/common';
import { ConfigModule } from '@/core/config/config.module';
import { DatabaseModule } from '@/database/database.module';
import { MicrosoftOAuthController } from './microsoft-oauth.controller';
import { MicrosoftOAuthService } from './microsoft-oauth.service';

@Module({
  imports: [ConfigModule, DatabaseModule],
  controllers: [MicrosoftOAuthController],
  providers: [MicrosoftOAuthService],
  exports: [MicrosoftOAuthService],
})
export class MicrosoftOAuthModule {}
