import { Module } from '@nestjs/common';
import { FeedbackController } from './feedback.controller';
import { FeedbackService } from './feedback.service';
import { AiModule } from '@/ai/ai.module';
import { DatabaseModule } from '@/database/database.module';
import { StorageModule } from '@/storage/storage.module';
import { InngestModule } from '@/inngest/inngest.module';
import { ContextGraphModule } from '@/context-graph/context-graph.module';

@Module({
  imports: [DatabaseModule, AiModule, StorageModule, InngestModule, ContextGraphModule],
  controllers: [FeedbackController],
  providers: [FeedbackService],
  exports: [FeedbackService],
})
export class FeedbackModule {}
