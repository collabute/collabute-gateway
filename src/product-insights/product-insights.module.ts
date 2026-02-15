import { Module } from '@nestjs/common';
import { ProductInsightsController } from './product-insights.controller';
import { ProductInsightsService } from './product-insights.service';
import { DatabaseModule } from '@/database/database.module';

@Module({
  imports: [DatabaseModule],
  controllers: [ProductInsightsController],
  providers: [ProductInsightsService],
  exports: [ProductInsightsService],
})
export class ProductInsightsModule {}
