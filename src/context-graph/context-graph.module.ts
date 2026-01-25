import { Global, Module } from '@nestjs/common';
import { Neo4jService } from './neo4j.service';
import { ContextPublisherService } from './services/context-publisher.service';
import { ContextGraphConsumerService } from './services/context-graph-consumer.service';
import { UserActionService } from './services/user-action.service';
import { GraphRAGService } from './services/graph-rag.service';
import { AgentContextService } from './services/agent-context.service';
import { InternalContextController } from './internal-context.controller';

@Global()
@Module({
  controllers: [InternalContextController],
  providers: [
    Neo4jService,
    ContextPublisherService,
    ContextGraphConsumerService,
    UserActionService,
    GraphRAGService,
    AgentContextService,
  ],
  exports: [
    Neo4jService,
    ContextPublisherService,
    UserActionService,
    GraphRAGService,
    AgentContextService,
  ],
})
export class ContextGraphModule {}
