import { Module } from '@nestjs/common';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { ConfigModule } from '@/core/config/config.module';
import { DatabaseModule } from '@/database/database.module';
import { IntegrationNotificationModule } from '@/integrations/shared/integration-notification.module';
import { GmailOAuthController } from './gmail-oauth.controller';
import { GmailOAuthService } from './gmail-oauth.service';

@Module({
  imports: [ConfigModule, DatabaseModule, IntegrationNotificationModule],
  controllers: [GmailOAuthController],
  providers: [TokenEncryptionService, GmailOAuthService],
  exports: [GmailOAuthService],
})
export class GmailOAuthModule {}
