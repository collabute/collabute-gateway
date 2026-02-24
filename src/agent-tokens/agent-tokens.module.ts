import { Module } from '@nestjs/common';
import { AgentTokensController } from './agent-tokens.controller';
import { AgentTokensService } from './agent-tokens.service';

@Module({
  controllers: [AgentTokensController],
  providers: [AgentTokensService],
  exports: [AgentTokensService],
})
export class AgentTokensModule {}
