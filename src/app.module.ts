import { DocumentsModule } from './product/documents/documents.module';
import { Module } from '@nestjs/common';
import { ConfigModule } from './core/config/config.module';
import { DatabaseModule } from './database/database.module';
import { RedisModule } from './core/redis/redis.module';
import { ContextGraphModule } from './intelligence/context-graph/context-graph.module';
import { SessionModule } from './identity/session/session.module';
import { RoutingModule } from './edge/routing/routing.module';
import { ProxyModule } from './edge/proxy/proxy.module';
import { CommonModule } from './core/common/common.module';
import { PermissionsModule } from './identity/permissions/permissions.module';
import { GatewayModule } from './edge/gateway/gateway.module';
import { HealthModule } from './core/health/health.module';
import { AuthModule } from './identity/auth/auth.module';
import { WidgetsModule } from './product/widgets/widgets.module';
import { FoldersModule } from './product/folders/folders.module';
import { SchedulesModule } from './product/schedules/schedules.module';
import { MeetingTrailModule } from './product/meeting-trail/meeting-trail.module';
import { YearInReviewModule } from './product/year-in-review/year-in-review.module';
import { GoogleOAuthModule } from './integrations/google-oauth/google-oauth.module';
import { GmailOAuthModule } from './integrations/gmail-oauth/gmail-oauth.module';
import { MicrosoftOAuthModule } from './integrations/microsoft-oauth/microsoft-oauth.module';
import { CaldavModule } from './integrations/caldav/caldav.module';
import { BookingProvidersModule } from './integrations/booking-providers/booking-providers.module';
import { CalendlyOAuthModule } from './integrations/calendly-oauth/calendly-oauth.module';
import { CalcomOAuthModule } from './integrations/calcom-oauth/calcom-oauth.module';
import { OAuthTokenBackfillModule } from './integrations/shared/oauth-token-backfill.module';
import { InboxModule } from './product/inbox/inbox.module';
import { OnboardingModule } from './identity/onboarding/onboarding.module';
import { TeamModule } from './identity/team/team.module';
import { AccountDeletionModule } from './identity/account-deletion/account-deletion.module';
import { AgentPreferencesModule } from './agent/agent-preferences/agent-preferences.module';
import { InsightEngineModule } from './intelligence/insight-engine/insight-engine.module';
import { WorkosWebhookModule } from './identity/workos-webhook/workos-webhook.module';
import { FeedbackModule } from './intelligence/feedback/feedback.module';
import { ProductInsightsModule } from './intelligence/product-insights/product-insights.module';
import { BuildRecommendationsModule } from './intelligence/build-recommendations/build-recommendations.module';
import { LinearModule } from './integrations/linear/linear.module';
import { JiraModule } from './integrations/jira/jira.module';
import { ReferralModule } from './commerce/referral/referral.module';
import { AffiliatesModule } from './commerce/affiliates/affiliates.module';
import { GrowthModule } from './commerce/growth/growth.module';
import { BillingModule } from './commerce/billing/billing.module';
import { AppSumoModule } from './commerce/appsumo/appsumo.module';
import { RetrievalModule } from './intelligence/retrieval/retrieval.module';
import { VercelModule } from './integrations/vercel/vercel.module';
import { GithubModule } from './integrations/github/github.module';
import { CodingAgentsModule } from './integrations/coding-agents/coding-agents.module';
import { PosthogMcpModule } from './integrations/posthog-mcp';
import { McpConnectorsModule } from './integrations/mcp-connectors';
import { NotionModule } from './integrations/notion';
import { GranolaModule } from './integrations/granola';
import { ImessageModule } from './integrations/imessage';
import { AgentTokensModule } from './agent/agent-tokens/agent-tokens.module';
import { AgentAccessModule } from './agent/agent-access/agent-access.module';
import { McpModule } from './agent/mcp/mcp.module';
import { AgentProposalsModule } from './agent/agent-proposals/agent-proposals.module';
import { ImplementationModule } from './implementation/implementation.module';
import { EarlyBirdModule } from './product/early-bird/early-bird.module';
import { PushTokensModule } from './product/push-tokens/push-tokens.module';
import { PushProducerModule } from './product/push-producer/push-producer.module';
import { WebsiteSignupsModule } from './product/website-signups/website-signups.module';
import { StartupGrantsModule } from './product/startup-grants/startup-grants.module';
import { SupportRequestsModule } from './product/support-requests/support-requests.module';
import { PlatformAdminModule } from './product/platform-admin/platform-admin.module';
import { InngestModule } from './jobs/inngest/inngest.module';
import { EmailModule } from './core/email/email.module';
import { MailerModule } from './core/email/mailer.module';
import { EmailComposerModule } from './core/email/composer/email-composer.module';
import { BrowserCompanionModule } from './product/browser-companion/browser-companion.module';
import { DashboardIntegrationStatusModule } from './integrations/dashboard-status/dashboard-integration-status.module';
import { LifecycleModule } from './product/lifecycle/lifecycle.module';
import { ThrottlerModule } from '@nestjs/throttler';

@Module({
  imports: [
    ThrottlerModule.forRoot([
      {
        name: 'default',
        ttl: 60_000,
        limit: 600,
      },
    ]),
    ConfigModule,
    DatabaseModule,
    RedisModule,
    ContextGraphModule, // Context graph for AI agents
    SessionModule,
    RoutingModule,
    ProxyModule,
    CommonModule,
    PermissionsModule, // Permission evaluation and guards
    HealthModule,
    AuthModule, // Auth routes must be before GatewayModule (catch-all)
    WidgetsModule, // Widget token generation for Pipes
    GoogleOAuthModule, // Direct Google OAuth for calendar
    GmailOAuthModule, // WorkOS-gated Gmail verification demo
    MicrosoftOAuthModule, // Direct Microsoft OAuth for Outlook calendar
    CaldavModule, // CalDAV calendar accounts (iCloud, Fastmail, Nextcloud, ...)
    BookingProvidersModule, // Calendly / Cal.com webhook receiver and shared OAuth plumbing
    CalendlyOAuthModule, // Calendly OAuth booking source
    CalcomOAuthModule, // Cal.com Cloud OAuth booking source
    OAuthTokenBackfillModule, // Encrypts OAuth tokens stored before encryption at rest
    DocumentsModule,
    FoldersModule, // User folders/collections for organizing data
    SchedulesModule, // User schedules & recurring automations
    InboxModule, // User inbox notifications
    OnboardingModule, // Organization onboarding flow
    TeamModule, // Team member management and invitations
    AccountDeletionModule, // In-app account deletion (DELETE /api/users/me)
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
    AppSumoModule, // AppSumo Licensing API v2 webhook, OAuth redirect, and lifetime grants
    AffiliatesModule, // Partner links, commissions, and Stripe Connect payouts
    GrowthModule, // 2,000-word referral gifts and bounties, /switch requests, perk codes
    RetrievalModule, // Memory-first retrieval endpoints and orchestration
    VercelModule, // Vercel OAuth & marketplace linking endpoints
    GithubModule, // GitHub App install, webhook, and installation tokens
    CodingAgentsModule, // Cursor / Tembo / Devin BYO API key connections
    PosthogMcpModule, // PostHog hosted MCP OAuth integration
    McpConnectorsModule, // Per-user remote MCP connectors (Linear, ...) at /api/mcp-connectors
    NotionModule, // Notion OAuth + REST tools for AI agents
    GranolaModule, // Granola BYO API key / CSV import into company brain
    ImessageModule, // iMessage agent settings API and internal sends (Photon)
    AgentTokensModule, // Personal access token management for external AI agent clients
    AgentAccessModule, // List and revoke MCP connections; revoke agent access on member removal
    AgentProposalsModule, // Proposal queue and approval endpoints for AI write actions
    ImplementationModule, // Cursor/Tembo/Devin task→PR dispatch via write proposals
    MeetingTrailModule, // GET /api/meetings/:id/trail, served here ahead of the meetings proxy
    YearInReviewModule, // GET /api/year-in-review/:year, the signed-in user's 2026 stats
    McpModule, // MCP transport and capability registry for external AI agents
    EarlyBirdModule, // Public landing capture for Windows early access
    WebsiteSignupsModule, // Public website download signup capture
    StartupGrantsModule, // Public startup grant applications from the landing page
    SupportRequestsModule, // Landing contact form, answered from the admin page
    PlatformAdminModule, // Founder-only users, billing, and grant overview
    EmailComposerModule, // Admin email composer, campaigns and email automations
    PushTokensModule, // Device push-notification token registration
    PushProducerModule, // APNs producer; fans out to registered tokens
    InngestModule, // Serves gateway's own Inngest functions at /api/inngest-gateway
    MailerModule, // Global AWS SES mailer used by every outbound email
    EmailModule, // Transactional email sending (SES, via Inngest)
    BrowserCompanionModule, // Browser Meet detector pairing and device credentials
    DashboardIntegrationStatusModule, // One dashboard request for all integration statuses
    LifecycleModule, // PostHog-driven activation follow-up emails
    GatewayModule, // Must stay last -- catch-all proxy
  ],
})
export class AppModule {}
