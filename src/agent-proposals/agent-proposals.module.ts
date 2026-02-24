import { Module } from '@nestjs/common';
import { AgentProposalsController } from './agent-proposals.controller';
import { AgentProposalsService } from './agent-proposals.service';

@Module({
  controllers: [AgentProposalsController],
  providers: [AgentProposalsService],
  exports: [AgentProposalsService],
})
export class AgentProposalsModule {}

