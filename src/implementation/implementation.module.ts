import { Module } from '@nestjs/common';
import { AgentProposalsModule } from '@/agent/agent-proposals/agent-proposals.module';
import { AgentTokensModule } from '@/agent/agent-tokens/agent-tokens.module';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { CodingAgentAdapterRegistry } from './adapters/adapter.registry';
import { CursorAdapter } from './adapters/cursor.adapter';
import { TemboAdapter } from './adapters/tembo.adapter';
import { ContextPackagerService } from './context-packager.service';
import { ImplementationController } from './implementation.controller';
import { ImplementationLaunchService } from './implementation-launch.service';
import { ImplementationService } from './implementation.service';
import { ImplementationStatusService } from './implementation-status.service';

@Module({
  imports: [AgentProposalsModule, AgentTokensModule],
  controllers: [ImplementationController],
  providers: [
    TokenEncryptionService,
    ContextPackagerService,
    CursorAdapter,
    TemboAdapter,
    CodingAgentAdapterRegistry,
    ImplementationService,
    ImplementationLaunchService,
    ImplementationStatusService,
  ],
  exports: [ImplementationLaunchService, ImplementationService, ImplementationStatusService],
})
export class ImplementationModule {}
