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

@Module({
  imports: [ConfigModule, forwardRef(() => BillingModule), forwardRef(() => ContextGraphModule)],
  controllers: [DictationRouteController, DictationQuotaController, DictationCleanController],
  providers: [
    VercelAiService,
    FeedbackAiService,
    RecommendationsAiService,
    PosthogAnalyticsService,
    DictationRouteService,
    DictationQuotaService,
    DictationCleanService,
  ],
  exports: [VercelAiService, FeedbackAiService, RecommendationsAiService, PosthogAnalyticsService],
})
export class AiModule {}
