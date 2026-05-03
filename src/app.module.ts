import { Module } from '@nestjs/common';
import { ConfigModule } from './config/config.module';
import { DatabaseModule } from './database/database.module';
import { RedisModule } from './redis/redis.module';
import { ContextGraphModule } from './context-graph/context-graph.module';
import { SessionModule } from './session/session.module';
import { RoutingModule } from './routing/routing.module';
import { ProxyModule } from './proxy/proxy.module';
import { CommonModule } from './common/common.module';
import { PermissionsModule } from './permissions/permissions.module';
import { GatewayModule } from './gateway/gateway.module';
import { HealthModule } from './health/health.module';
import { AuthModule } from './auth/auth.module';
import { WidgetsModule } from './widgets/widgets.module';
import { FoldersModule } from './folders/folders.module';
import { GoogleOAuthModule } from './google-oauth/google-oauth.module';
import { InboxModule } from './inbox/inbox.module';
import { OnboardingModule } from './onboarding/onboarding.module';
import { TeamModule } from './team/team.module';
import { AgentPreferencesModule } from './agent-preferences/agent-preferences.module';
import { InsightEngineModule } from './insight-engine/insight-engine.module';
import { WorkosWebhookModule } from './workos-webhook/workos-webhook.module';
import { FeedbackModule } from './feedback/feedback.module';
import { ProductInsightsModule } from './product-insights/product-insights.module';
import { BuildRecommendationsModule } from './build-recommendations/build-recommendations.module';
import { LinearModule } from './linear/linear.module';
import { JiraModule } from './jira/jira.module';
import { ReferralModule } from './referral/referral.module';
import { BillingModule } from './billing/billing.module';
import { RetrievalModule } from './modules/retrieval/retrieval.module';
import { VercelModule } from './vercel/vercel.module';
import { PosthogMcpModule } from './posthog-mcp';
import { AgentTokensModule } from './agent-tokens/agent-tokens.module';
import { McpModule } from './mcp/mcp.module';
import { AgentProposalsModule } from './agent-proposals/agent-proposals.module';
import { EarlyBirdModule } from './early-bird/early-bird.module';
import { PushTokensModule } from './push-tokens/push-tokens.module';
import { PushProducerModule } from './push-producer/push-producer.module';
import { WebsiteSignupsModule } from './website-signups/website-signups.module';

@Module({
  imports: [
    ConfigModule,
    DatabaseModule,
    RedisModule,
    ContextGraphModule, // Neo4j context graph for AI agents
    SessionModule,
    RoutingModule,
    ProxyModule,
    CommonModule,
    PermissionsModule, // Permission evaluation and guards
    HealthModule,
    AuthModule, // Auth routes must be before GatewayModule (catch-all)
    WidgetsModule, // Widget token generation for Pipes
    GoogleOAuthModule, // Direct Google OAuth for calendar
    FoldersModule, // User folders/collections for organizing data
    InboxModule, // User inbox notifications
    OnboardingModule, // Organization onboarding flow
    TeamModule, // Team member management and invitations
    AgentPreferencesModule, // Agent autonomy preferences per user
    InsightEngineModule, // Cross-meeting intelligence and insights
    WorkosWebhookModule, // WorkOS webhook sync for invitations/memberships
    FeedbackModule, // Feedback upload and retrieval
    ProductInsightsModule, // Product insights dashboard, pain points, feature requests, trends
    BuildRecommendationsModule, // Build recommendations generation and management
    LinearModule, // Unified Linear OAuth (user + agent) and webhook handler
    JiraModule, // Jira OAuth (Atlassian Cloud) and integration endpoints
    ReferralModule, // Referral program and credits
    BillingModule, // Stripe subscriptions per organization
    RetrievalModule, // Memory-first retrieval endpoints and orchestration
    VercelModule, // Vercel OAuth & marketplace linking endpoints
    PosthogMcpModule, // PostHog hosted MCP OAuth integration
    AgentTokensModule, // Personal access token management for external AI agent clients
    AgentProposalsModule, // Proposal queue and approval endpoints for AI write actions
    McpModule, // MCP transport and capability registry for external AI agents
    EarlyBirdModule, // Public landing capture for Windows early access
    WebsiteSignupsModule, // Public website download signup capture
    PushTokensModule, // Device push-notification token registration
    PushProducerModule, // APNs producer; fans out to registered tokens
    GatewayModule, // Must stay last -- catch-all proxy
  ],
})
export class AppModule {}
