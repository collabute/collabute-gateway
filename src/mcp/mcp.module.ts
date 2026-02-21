import { Module } from '@nestjs/common';
import { AgentTokensModule } from '@/agent-tokens/agent-tokens.module';
import { RetrievalModule } from '@/modules/retrieval/retrieval.module';
import { PermissionsModule } from '@/permissions/permissions.module';
import { VercelModule } from '@/vercel/vercel.module';
import { AgentProposalsModule } from '@/agent-proposals/agent-proposals.module';
import { McpController } from './mcp.controller';
import { McpOAuthController } from './mcp-oauth.controller';
import { McpRegistryService } from './mcp-registry.service';
import { McpAuthGuard } from './mcp-auth.guard';
import { McpAuditService } from './mcp-audit.service';
import { McpRateLimitService } from './mcp-rate-limit.service';
import { McpOAuthService } from './mcp-oauth.service';

@Module({
  imports: [AgentTokensModule, RetrievalModule, PermissionsModule, VercelModule, AgentProposalsModule],
  controllers: [McpController, McpOAuthController],
  providers: [
    McpRegistryService,
    McpAuthGuard,
    McpAuditService,
    McpRateLimitService,
    McpOAuthService,
  ],
})
export class McpModule {}
