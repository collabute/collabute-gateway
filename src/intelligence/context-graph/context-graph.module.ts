import { Global, Module, forwardRef } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { AiModule } from '@/intelligence/ai/ai.module';
import { GraphDbService } from './graph-db.service';
import { ContextPublisherService } from './services/context-publisher.service';
import { ContextGraphConsumerService } from './services/context-graph-consumer.service';
import { UserActionService } from './services/user-action.service';
import { GraphRAGService } from './services/graph-rag.service';
import { ParticipantContextService } from './services/participant-context.service';
import { AgentContextService } from './services/agent-context.service';
import { MemoryLifecycleService } from './services/memory-lifecycle.service';
import { OrgContextService } from './services/org-context.service';
import { EmbeddingService } from './services/embedding.service';
import { MemoryInjectorService } from './services/memory-injector.service';
import { UserPreferenceService } from './services/user-preference.service';
import { InternalContextController } from './internal-context.controller';
import { BehaviorLearningService } from './services/behavior-learning.service';
import { BehaviorEventsController } from './behavior-events.controller';
import { BEHAVIOR_LEARNING_SERVICE } from './interfaces/behavior-learning.interface';
import { AgentPreferencesModule } from '@/agent/agent-preferences/agent-preferences.module';
import { FoldersModule } from '@/product/folders/folders.module';
import { AgentMemoryService } from './services/agent-memory.service';
import { CompanyBrainService } from './services/company-brain.service';
import { AgentMemoryRouterService } from './services/agent-memory-router.service';
import { UserMemoryModule } from '@/intelligence/user-memory/user-memory.module';

@Global()
@Module({
  imports: [
    ScheduleModule.forRoot(),
    forwardRef(() => AiModule),
    AgentPreferencesModule,
    FoldersModule,
    UserMemoryModule,
  ],
  controllers: [InternalContextController, BehaviorEventsController],
  providers: [
    GraphDbService,
    ContextPublisherService,
    ContextGraphConsumerService,
    UserActionService,
    GraphRAGService,
    ParticipantContextService,
    AgentContextService,
    MemoryLifecycleService,
    OrgContextService,
    EmbeddingService,
    MemoryInjectorService,
    AgentMemoryService,
    AgentMemoryRouterService,
    CompanyBrainService,
    UserPreferenceService,
    BehaviorLearningService,
    {
      provide: BEHAVIOR_LEARNING_SERVICE,
      useExisting: BehaviorLearningService,
    },
  ],
  exports: [
    GraphDbService,
    ContextPublisherService,
    UserActionService,
    GraphRAGService,
    ParticipantContextService,
    AgentContextService,
    MemoryLifecycleService,
    OrgContextService,
    EmbeddingService,
    MemoryInjectorService,
    AgentMemoryService,
    AgentMemoryRouterService,
    CompanyBrainService,
    UserPreferenceService,
    BehaviorLearningService,
  ],
})
export class ContextGraphModule {}
