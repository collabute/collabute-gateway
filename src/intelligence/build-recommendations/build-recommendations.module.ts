import { Module } from '@nestjs/common';
import { BuildRecommendationsController } from './build-recommendations.controller';
import { BuildRecommendationsService } from './build-recommendations.service';
import { AiModule } from '@/intelligence/ai/ai.module';
import { DatabaseModule } from '@/database/database.module';

@Module({
  imports: [DatabaseModule, AiModule],
  controllers: [BuildRecommendationsController],
  providers: [BuildRecommendationsService],
  exports: [BuildRecommendationsService],
})
export class BuildRecommendationsModule {}
