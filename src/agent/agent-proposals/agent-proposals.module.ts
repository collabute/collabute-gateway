import { Module } from '@nestjs/common';
import { InngestService } from '@/jobs/inngest/inngest.service';
import { AgentProposalsController } from './agent-proposals.controller';
import { AgentProposalsService } from './agent-proposals.service';

@Module({
  controllers: [AgentProposalsController],
  providers: [AgentProposalsService, InngestService],
  exports: [AgentProposalsService],
})
export class AgentProposalsModule {}
