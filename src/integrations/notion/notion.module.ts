import { Module } from '@nestjs/common';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { IntegrationNotificationModule } from '@/integrations/shared/integration-notification.module';
import { InternalNotionController } from './internal-notion.controller';
import { NotionApiService } from './notion-api.service';
import { NotionMarkdownService } from './notion-markdown.service';
import { NotionOauthService } from './notion-oauth.service';
import { NotionController } from './notion.controller';

@Module({
  imports: [IntegrationNotificationModule],
  controllers: [NotionController, InternalNotionController],
  providers: [TokenEncryptionService, NotionOauthService, NotionApiService, NotionMarkdownService],
  exports: [NotionOauthService, NotionApiService],
})
export class NotionModule {}
