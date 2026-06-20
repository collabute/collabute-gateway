import { Module } from '@nestjs/common';
import { AiModule } from '@/intelligence/ai/ai.module';
import { AgentTokensController } from './agent-tokens.controller';
import { AgentTokensService } from './agent-tokens.service';

@Module({
  imports: [AiModule],
  controllers: [AgentTokensController],
  providers: [AgentTokensService],
  exports: [AgentTokensService],
})
export class AgentTokensModule {}
