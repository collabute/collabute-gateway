import { Module } from '@nestjs/common';
import { FeedbackIntegrationsController } from './feedback-integrations.controller';
import { FeedbackIntegrationsService } from './feedback-integrations.service';
import { DatabaseModule } from '@/database/database.module';
import { ConfigModule } from '@/core/config/config.module';

@Module({
  imports: [DatabaseModule, ConfigModule],
  controllers: [FeedbackIntegrationsController],
  providers: [FeedbackIntegrationsService],
  exports: [FeedbackIntegrationsService],
})
export class FeedbackIntegrationsModule {}
