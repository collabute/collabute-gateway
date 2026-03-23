import { Module } from '@nestjs/common';
import { AiModule } from '@/ai/ai.module';
import { InsightEngineController } from './insight-engine.controller';
import { DecisionTrackerService } from './services/decision-tracker.service';
import { TopicIntelligenceService } from './services/topic-intelligence.service';
import { DigestGeneratorService } from './services/digest-generator.service';
import { TeamInsightsService } from './services/team-insights.service';
import { MemoryAnalyticsService } from './services/memory-analytics.service';

@Module({
  imports: [AiModule],
  controllers: [InsightEngineController],
  providers: [
    DecisionTrackerService,
    TopicIntelligenceService,
    DigestGeneratorService,
    TeamInsightsService,
    MemoryAnalyticsService,
  ],
  exports: [
    DecisionTrackerService,
    TopicIntelligenceService,
    DigestGeneratorService,
    TeamInsightsService,
    MemoryAnalyticsService,
  ],
})
export class InsightEngineModule {}
