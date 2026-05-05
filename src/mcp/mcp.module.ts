import { Module } from '@nestjs/common';
import { AiModule } from '@/ai/ai.module';
import { RetrievalModule } from '@/modules/retrieval/retrieval.module';
import { PermissionsModule } from '@/permissions/permissions.module';
import { VercelModule } from '@/vercel/vercel.module';
import { PosthogMcpModule } from '@/posthog-mcp';
import { AgentProposalsModule } from '@/agent-proposals/agent-proposals.module';
import { McpController } from './mcp.controller';
import { McpOAuthController } from './mcp-oauth.controller';
import { McpOAuthCompatController } from './mcp-oauth-compat.controller';
import { McpWellKnownController } from './mcp-well-known.controller';
import { InternalMcpController } from './internal-mcp.controller';
import { McpProviderIntegrationsController } from './mcp-provider-integrations.controller';
import { McpRegistryService } from './mcp-registry.service';
import { McpAuthGuard } from './mcp-auth.guard';
import { McpAuditService } from './mcp-audit.service';
import { McpRateLimitService } from './mcp-rate-limit.service';
import { McpOAuthService } from './mcp-oauth.service';
import { McpMaintenanceService } from './mcp-maintenance.service';

@Module({
  imports: [
    RetrievalModule,
    PermissionsModule,
    VercelModule,
    PosthogMcpModule,
    AgentProposalsModule,
    AiModule,
  ],
  controllers: [
    McpController,
    McpOAuthController,
    McpOAuthCompatController,
    McpWellKnownController,
    InternalMcpController,
    McpProviderIntegrationsController,
  ],
  providers: [
    McpRegistryService,
    McpAuthGuard,
    McpAuditService,
    McpRateLimitService,
    McpOAuthService,
    McpMaintenanceService,
  ],
})
export class McpModule {}
