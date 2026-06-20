import { Module } from '@nestjs/common';
import { AgentPreferencesController } from './agent-preferences.controller';
import { AgentPreferencesService } from './agent-preferences.service';

@Module({
  controllers: [AgentPreferencesController],
  providers: [AgentPreferencesService],
  exports: [AgentPreferencesService],
})
export class AgentPreferencesModule {}
