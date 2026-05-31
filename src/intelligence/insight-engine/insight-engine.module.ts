import { Module } from '@nestjs/common';
import { AiModule } from '@/intelligence/ai/ai.module';
import { ConfigModule } from '@/core/config/config.module';
import { InsightEngineController } from './insight-engine.controller';
import { DecisionTrackerService } from './services/decision-tracker.service';
import { TopicIntelligenceService } from './services/topic-intelligence.service';
import { DigestGeneratorService } from './services/digest-generator.service';
import { TeamInsightsService } from './services/team-insights.service';
import { MemoryAnalyticsService } from './services/memory-analytics.service';
import { MorningBriefingService } from './services/morning-briefing.service';
import { ProactiveDeckService } from './services/proactive-deck.service';
import { BlockerEscalationService } from './services/blocker-escalation.service';

@Module({
  imports: [ConfigModule, AiModule],
  controllers: [InsightEngineController],
  providers: [
    DecisionTrackerService,
    TopicIntelligenceService,
    DigestGeneratorService,
    TeamInsightsService,
    MemoryAnalyticsService,
    MorningBriefingService,
    ProactiveDeckService,
    BlockerEscalationService,
  ],
  exports: [
    DecisionTrackerService,
    TopicIntelligenceService,
    DigestGeneratorService,
    TeamInsightsService,
    MemoryAnalyticsService,
    MorningBriefingService,
    ProactiveDeckService,
    BlockerEscalationService,
  ],
})
export class InsightEngineModule {}
