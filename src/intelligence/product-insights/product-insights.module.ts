import { Module } from '@nestjs/common';
import { AiModule } from '@/intelligence/ai/ai.module';
import { ProductInsightsController } from './product-insights.controller';
import { ProductInsightsService } from './product-insights.service';
import { DatabaseModule } from '@/database/database.module';

@Module({
  imports: [DatabaseModule, AiModule],
  controllers: [ProductInsightsController],
  providers: [ProductInsightsService],
  exports: [ProductInsightsService],
})
export class ProductInsightsModule {}
