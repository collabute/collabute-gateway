import { Module } from '@nestjs/common';
import { FeedbackIntegrationsController } from './feedback-integrations.controller';
import { FeedbackIntegrationsService } from './feedback-integrations.service';
import { DatabaseModule } from '@/database/database.module';
import { ConfigModule } from '@/core/config/config.module';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';

@Module({
  imports: [DatabaseModule, ConfigModule],
  controllers: [FeedbackIntegrationsController],
  providers: [TokenEncryptionService, FeedbackIntegrationsService],
  exports: [FeedbackIntegrationsService],
})
export class FeedbackIntegrationsModule {}
