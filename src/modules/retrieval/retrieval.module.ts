import { Module } from '@nestjs/common';
import { ContextGraphModule } from '@/context-graph/context-graph.module';
import { RetrievalController } from './retrieval.controller';
import { RetrievalService } from './retrieval.service';
import { QueryExpansionService } from './query-expansion.service';
import { Neo4jRetrieverService } from './neo4j-retriever.service';
import { RerankerService } from './reranker.service';
import { AuthScopeService } from './auth-scope.service';
import { RetrievalMetricsService } from './retrieval.metrics';

@Module({
  imports: [ContextGraphModule],
  controllers: [RetrievalController],
  providers: [
    RetrievalService,
    QueryExpansionService,
    Neo4jRetrieverService,
    RerankerService,
    AuthScopeService,
    RetrievalMetricsService,
  ],
  exports: [RetrievalService],
})
export class RetrievalModule {}
