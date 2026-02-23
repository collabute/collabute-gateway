import { Module, forwardRef } from '@nestjs/common';
import { VercelAiService } from './vercel-ai.service';
import { FeedbackAiService } from './feedback-ai.service';
import { RecommendationsAiService } from './recommendations-ai.service';
import { PosthogAnalyticsService } from './posthog-analytics.service';
import { ContextGraphModule } from '@/context-graph/context-graph.module';
import { ConfigModule } from '@/config/config.module';

@Module({
  imports: [ConfigModule, forwardRef(() => ContextGraphModule)],
  providers: [
    VercelAiService,
    FeedbackAiService,
    RecommendationsAiService,
    PosthogAnalyticsService,
  ],
  exports: [
    VercelAiService,
    FeedbackAiService,
    RecommendationsAiService,
    PosthogAnalyticsService,
  ],
})
export class AiModule {}
