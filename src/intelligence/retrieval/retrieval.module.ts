import { Module } from '@nestjs/common';
import { ContextGraphModule } from '@/intelligence/context-graph/context-graph.module';
import { RetrievalController } from './retrieval.controller';
import { RetrievalService } from './retrieval.service';
import { QueryExpansionService } from './query-expansion.service';
import { MemoryRetrieverService } from './memory-retriever.service';
import { RerankerService } from './reranker.service';
import { AuthScopeService } from './auth-scope.service';
import { RetrievalMetricsService } from './retrieval.metrics';

@Module({
  imports: [ContextGraphModule],
  controllers: [RetrievalController],
  providers: [
    RetrievalService,
    QueryExpansionService,
    MemoryRetrieverService,
    RerankerService,
    AuthScopeService,
    RetrievalMetricsService,
  ],
  exports: [RetrievalService],
})
export class RetrievalModule {}
