import { Module, forwardRef } from '@nestjs/common';
import { AiModule } from '@/intelligence/ai/ai.module';
import { RetrievalModule } from '@/intelligence/retrieval/retrieval.module';
import { PermissionsModule } from '@/identity/permissions/permissions.module';
import { VercelModule } from '@/integrations/vercel/vercel.module';
import { GithubModule } from '@/integrations/github/github.module';
import { PosthogMcpModule } from '@/integrations/posthog-mcp';
import { NotionModule } from '@/integrations/notion';
import { McpConnectorsModule } from '@/integrations/mcp-connectors';
import { MicrosoftOAuthModule } from '@/integrations/microsoft-oauth/microsoft-oauth.module';
import { GmailOAuthModule } from '@/integrations/gmail-oauth/gmail-oauth.module';
import { AgentTokensModule } from '@/agent/agent-tokens/agent-tokens.module';
import { AgentProposalsModule } from '@/agent/agent-proposals/agent-proposals.module';
import { ImplementationModule } from '@/implementation/implementation.module';
import { UserMemoryModule } from '@/intelligence/user-memory/user-memory.module';
import { InboxModule } from '@/product/inbox/inbox.module';
import { McpController } from './mcp.controller';
import { McpOAuthController } from './mcp-oauth.controller';
import { McpOAuthCompatController } from './mcp-oauth-compat.controller';
import { McpWellKnownController } from './mcp-well-known.controller';
import { InternalMcpController } from './internal-mcp.controller';
import { McpProviderIntegrationsController } from './mcp-provider-integrations.controller';
import { McpRegistryService } from './mcp-registry.service';
import { McpAuthGuard } from './mcp-auth.guard';
import { McpTransportGuard } from './mcp-transport.guard';
import { McpAuditService } from './mcp-audit.service';
import { McpRateLimitService } from './mcp-rate-limit.service';
import { McpOAuthService } from './mcp-oauth.service';
import { McpMaintenanceService } from './mcp-maintenance.service';
import { McpVoiceTokenController } from './mcp-voice-token.controller';
import { VoiceTokenService } from '@/edge/gateway/voice-token.service';
import { BillingModule } from '@/commerce/billing/billing.module';

@Module({
  imports: [
    RetrievalModule,
    PermissionsModule,
    VercelModule,
    GithubModule,
    PosthogMcpModule,
    NotionModule,
    McpConnectorsModule,
    MicrosoftOAuthModule,
    GmailOAuthModule,
    AgentTokensModule,
    AgentProposalsModule,
    ImplementationModule,
    AiModule,
    UserMemoryModule,
    BillingModule,
    // InboxModule sits on the Email → Inngest → Implementation import cycle.
    forwardRef(() => InboxModule),
  ],
  controllers: [
    McpController,
    McpOAuthController,
    McpOAuthCompatController,
    McpWellKnownController,
    InternalMcpController,
    McpProviderIntegrationsController,
    McpVoiceTokenController,
  ],
  providers: [
    McpRegistryService,
    McpAuthGuard,
    McpTransportGuard,
    McpAuditService,
    McpRateLimitService,
    McpOAuthService,
    McpMaintenanceService,
    VoiceTokenService,
  ],
})
export class McpModule {}
