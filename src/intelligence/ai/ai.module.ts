import { Module, forwardRef } from '@nestjs/common';
import { OpenRouterService } from './openrouter.service';
import { FeedbackAiService } from './feedback-ai.service';
import { RecommendationsAiService } from './recommendations-ai.service';
import { PosthogAnalyticsService } from './posthog-analytics.service';
import { ContextGraphModule } from '@/intelligence/context-graph/context-graph.module';
import { ConfigModule } from '@/core/config/config.module';

@Module({
  imports: [ConfigModule, forwardRef(() => ContextGraphModule)],
  providers: [
    OpenRouterService,
    FeedbackAiService,
    RecommendationsAiService,
    PosthogAnalyticsService,
  ],
  exports: [OpenRouterService, FeedbackAiService, RecommendationsAiService, PosthogAnalyticsService],
})
export class AiModule {}
