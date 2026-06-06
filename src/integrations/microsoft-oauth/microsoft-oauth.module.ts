import { Module } from '@nestjs/common';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { ConfigModule } from '@/core/config/config.module';
import { DatabaseModule } from '@/database/database.module';
import { MicrosoftOAuthController } from './microsoft-oauth.controller';
import { MicrosoftOAuthService } from './microsoft-oauth.service';

@Module({
  imports: [ConfigModule, DatabaseModule],
  controllers: [MicrosoftOAuthController],
  providers: [TokenEncryptionService, MicrosoftOAuthService],
  exports: [MicrosoftOAuthService],
})
export class MicrosoftOAuthModule {}
