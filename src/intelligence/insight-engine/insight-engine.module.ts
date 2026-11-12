import { Module } from '@nestjs/common';
import { AiModule } from '@/intelligence/ai/ai.module';
import { ConfigModule } from '@/core/config/config.module';
import { InsightEngineController } from './insight-engine.controller';
import { DecisionTrackerService } from './services/decision-tracker.service';
import { TopicIntelligenceService } from './services/topic-intelligence.service';
import { MorningBriefingService } from './services/morning-briefing.service';
import { ProactiveDeckService } from './services/proactive-deck.service';

@Module({
  imports: [ConfigModule, AiModule],
  controllers: [InsightEngineController],
  providers: [
    DecisionTrackerService,
    TopicIntelligenceService,
    MorningBriefingService,
    ProactiveDeckService,
  ],
  exports: [
    DecisionTrackerService,
    TopicIntelligenceService,
    MorningBriefingService,
    ProactiveDeckService,
  ],
})
export class InsightEngineModule {}
