import { Module } from '@nestjs/common';
import { GoogleOAuthController } from './google-oauth.controller';
import { GoogleOAuthService } from './google-oauth.service';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { ConfigModule } from '@/core/config/config.module';
import { DatabaseModule } from '@/database/database.module';
import { IntegrationNotificationModule } from '@/integrations/shared/integration-notification.module';

@Module({
  imports: [ConfigModule, DatabaseModule, IntegrationNotificationModule],
  controllers: [GoogleOAuthController],
  providers: [TokenEncryptionService, GoogleOAuthService],
  exports: [GoogleOAuthService],
})
export class GoogleOAuthModule {}
