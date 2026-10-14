import { Module } from '@nestjs/common';
import { AgentAccessController } from './agent-access.controller';
import { AgentAccessService } from './agent-access.service';

@Module({
  controllers: [AgentAccessController],
  providers: [AgentAccessService],
  exports: [AgentAccessService],
})
export class AgentAccessModule {}
