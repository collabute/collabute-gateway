import { Module, forwardRef } from '@nestjs/common';
import { VercelAiService } from './vercel-ai.service';
import { FeedbackAiService } from './feedback-ai.service';
import { RecommendationsAiService } from './recommendations-ai.service';
import { PosthogAnalyticsService } from './posthog-analytics.service';
import { DictationRouteController } from './dictation-route.controller';
import { DictationRouteService } from './dictation-route.service';
import { ContextGraphModule } from '@/intelligence/context-graph/context-graph.module';
import { BillingModule } from '@/commerce/billing/billing.module';
import { ConfigModule } from '@/core/config/config.module';
import { DictationQuotaController } from './dictation-quota.controller';
import { DictationQuotaService } from './dictation-quota.service';
import { DictationCleanController } from './dictation-clean.controller';
import { DictationCleanService } from './dictation-clean.service';
import { DictationTransformController } from './dictation-transform.controller';
import { DictationTransformService } from './dictation-transform.service';
import { VoiceProfileController } from './voice-profile.controller';
import { VoiceProfileService } from './voice-profile.service';

@Module({
  imports: [ConfigModule, forwardRef(() => BillingModule), forwardRef(() => ContextGraphModule)],
  controllers: [
    DictationRouteController,
    DictationQuotaController,
    DictationCleanController,
    DictationTransformController,
    VoiceProfileController,
  ],
  providers: [
    VercelAiService,
    FeedbackAiService,
    RecommendationsAiService,
    PosthogAnalyticsService,
    DictationRouteService,
    DictationQuotaService,
    DictationCleanService,
    DictationTransformService,
    VoiceProfileService,
  ],
  exports: [VercelAiService, FeedbackAiService, RecommendationsAiService, PosthogAnalyticsService],
})
export class AiModule {}
