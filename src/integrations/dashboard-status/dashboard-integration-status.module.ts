import { Module } from '@nestjs/common';
import { TeamModule } from '@/identity/team/team.module';
import { GoogleOAuthModule } from '@/integrations/google-oauth/google-oauth.module';
import { JiraModule } from '@/integrations/jira/jira.module';
import { LinearModule } from '@/integrations/linear/linear.module';
import { MicrosoftOAuthModule } from '@/integrations/microsoft-oauth/microsoft-oauth.module';
import { NotionModule } from '@/integrations/notion/notion.module';
import { PosthogMcpModule } from '@/integrations/posthog-mcp/posthog-mcp.module';
import { VercelModule } from '@/integrations/vercel/vercel.module';
import { GithubModule } from '@/integrations/github/github.module';
import { DashboardIntegrationStatusController } from './dashboard-integration-status.controller';
import { DashboardIntegrationStatusService } from './dashboard-integration-status.service';

@Module({
  imports: [
    GoogleOAuthModule,
    MicrosoftOAuthModule,
    LinearModule,
    JiraModule,
    VercelModule,
    GithubModule,
    PosthogMcpModule,
    NotionModule,
    TeamModule,
  ],
  controllers: [DashboardIntegrationStatusController],
  providers: [DashboardIntegrationStatusService],
})
export class DashboardIntegrationStatusModule {}
