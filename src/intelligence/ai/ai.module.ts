import { Module, forwardRef } from '@nestjs/common';
import { VercelAiService } from './vercel-ai.service';
import { FeedbackAiService } from './feedback-ai.service';
import { RecommendationsAiService } from './recommendations-ai.service';
import { PosthogAnalyticsService } from './posthog-analytics.service';
import { VoiceTokenController } from './voice-token.controller';
import { VoiceTokenService } from './voice-token.service';
import { DictationRouteController } from './dictation-route.controller';
import { DictationRouteService } from './dictation-route.service';
import { ContextGraphModule } from '@/intelligence/context-graph/context-graph.module';
import { ConfigModule } from '@/core/config/config.module';

@Module({
  imports: [ConfigModule, forwardRef(() => ContextGraphModule)],
  controllers: [VoiceTokenController, DictationRouteController],
  providers: [
    VercelAiService,
    FeedbackAiService,
    RecommendationsAiService,
    PosthogAnalyticsService,
    VoiceTokenService,
    DictationRouteService,
  ],
  exports: [
    VercelAiService,
    FeedbackAiService,
    RecommendationsAiService,
    PosthogAnalyticsService,
    VoiceTokenService,
  ],
})
export class AiModule {}
