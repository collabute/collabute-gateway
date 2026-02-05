import { Module } from '@nestjs/common';
import { BuildRecommendationsController } from './build-recommendations.controller';
import { BuildRecommendationsService } from './build-recommendations.service';
import { TaskServiceClient } from '@/common/clients/task-service.client';
import { AiModule } from '@/ai/ai.module';
import { DatabaseModule } from '@/database/database.module';

@Module({
  imports: [DatabaseModule, AiModule],
  controllers: [BuildRecommendationsController],
  providers: [BuildRecommendationsService, TaskServiceClient],
  exports: [BuildRecommendationsService],
})
export class BuildRecommendationsModule {}
