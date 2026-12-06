import { Module, forwardRef } from '@nestjs/common';
import { AgentProposalsModule } from '@/agent/agent-proposals/agent-proposals.module';
import { AgentTokensModule } from '@/agent/agent-tokens/agent-tokens.module';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { CodingAgentsModule } from '@/integrations/coding-agents/coding-agents.module';
import { GithubModule } from '@/integrations/github/github.module';
import { InboxModule } from '@/product/inbox/inbox.module';
import { CodingAgentAdapterRegistry } from './adapters/adapter.registry';
import { CursorAdapter } from './adapters/cursor.adapter';
import { DevinAdapter } from './adapters/devin.adapter';
import { TemboAdapter } from './adapters/tembo.adapter';
import { ContextPackagerService } from './context-packager.service';
import { ExternalTasksService } from './external-tasks.service';
import { ImplementationController } from './implementation.controller';
import { InternalExternalTasksController } from './internal-external-tasks.controller';
import { ImplementationLaunchService } from './implementation-launch.service';
import { ImplementationPreflightService } from './implementation-preflight.service';
import { ImplementationReviewService } from './implementation-review.service';
import { ImplementationService } from './implementation.service';
import { ImplementationStatusService } from './implementation-status.service';
import { ImplementationTrackerService } from './implementation-tracker.service';
import { PullRequestTrackerService } from './pull-request-tracker.service';
import { RepoBindingsController } from './repo-bindings.controller';
import { RepoBindingsService } from './repo-bindings.service';

@Module({
  imports: [
    AgentProposalsModule,
    AgentTokensModule,
    forwardRef(() => InboxModule),
    CodingAgentsModule,
    forwardRef(() => GithubModule),
  ],
  controllers: [ImplementationController, InternalExternalTasksController, RepoBindingsController],
  providers: [
    TokenEncryptionService,
    ContextPackagerService,
    ExternalTasksService,
    CursorAdapter,
    TemboAdapter,
    DevinAdapter,
    CodingAgentAdapterRegistry,
    ImplementationService,
    ImplementationLaunchService,
    ImplementationPreflightService,
    ImplementationReviewService,
    ImplementationStatusService,
    ImplementationTrackerService,
    PullRequestTrackerService,
    RepoBindingsService,
  ],
  exports: [
    ImplementationLaunchService,
    ImplementationService,
    ImplementationReviewService,
    ImplementationStatusService,
    PullRequestTrackerService,
    ContextPackagerService,
    RepoBindingsService,
  ],
})
export class ImplementationModule {}
