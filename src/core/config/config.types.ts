import { z } from 'zod';

export const ConfigSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    PORT: z.string().default('8080').transform(Number),

    DATABASE_URL: z.string().min(1),

    WORKOS_API_KEY: z.string().min(1),
    WORKOS_CLIENT_ID: z.string().min(1),
    WORKOS_COOKIE_PASSWORD: z.string().min(32),
    WORKOS_WEBHOOK_SECRET: z.string().min(1),
    WORKOS_ACTIONS_SECRET: z.string().min(1),
    WORKOS_JWT_ISSUER: z.string().url().optional(),
    BLOCKED_EMAIL_DOMAINS: z
      .string()
      .default(
        'gmail.com,googlemail.com,outlook.com,hotmail.com,live.com,yahoo.com,icloud.com,me.com,mac.com,protonmail.com,aol.com,mail.com,zoho.com,yandex.com,gmx.com',
      ),

    // Legacy support - will be overridden by routes.json
    BACKEND_TIMEOUT: z.string().default('30000').transform(Number),
    BACKEND_URL: z.string().url().default('http://localhost:3000'),

    // Service URLs (optional - defaults are in routes.json)
    MEETING_SERVICE_URL: z.string().url().optional(),
    TASK_SERVICE_URL: z.string().url().optional(),
    COMMUNICATION_SERVICE_URL: z.string().url().optional(),

    FRONTEND_URL: z.string().url().optional(),
    APP_URL: z.string().url().optional(),
    // Base URL of meeting share links; same variable meeting-service builds them from.
    SHARE_BASE_URL: z.string().url().optional(),
    LANDING_URL: z.string().url().default('https://collabute.ai'),
    BROWSER_COMPANION_INSTALL_URL: z.string().url().optional(),
    BROWSER_COMPANION_EXTENSION_ID: z
      .string()
      .regex(/^[a-p]{32}$/)
      .optional(),

    // Resend Contacts / Segments
    RESEND_API_KEY: z.string().min(1).optional(),
    RESEND_USER_SEGMENT_ID: z.string().min(1).optional(),
    RESEND_AUDIENCE_ID: z.string().min(1).optional(),

    // Outbound email (AWS SES send + preference-center links). Sending is
    // skipped until EMAIL_FROM_ADDRESS is set to an address on the verified
    // SES domain (collabute.ai). Credentials come from the AWS default chain.
    EMAIL_FROM_ADDRESS: z.string().min(1).optional(),
    EMAIL_FROM_NAME: z.string().min(1).default('Collabute AI'),
    // Reply-To used when a send doesn't set its own.
    EMAIL_REPLY_TO: z.string().min(1).optional(),
    // SES region; falls back to AWS_REGION, then us-east-1.
    SES_REGION: z.string().min(1).optional(),
    AWS_REGION: z.string().min(1).optional(),
    // Optional SES configuration set (event publishing, suppression).
    SES_CONFIGURATION_SET: z.string().min(1).optional(),
    // SNS topic SES publishes that configuration set's events to. The SES
    // webhook only accepts signed messages from this topic.
    SES_EVENTS_TOPIC_ARN: z.string().min(1).optional(),
    EMAIL_PREFERENCE_TOKEN_SECRET: z.string().min(32).optional(),
    // Admin email composer: extra addresses test sends may go to (comma separated),
    // on top of the platform admin, and the bulk send rate cap per second.
    EMAIL_TEST_RECIPIENTS: z.string().optional(),
    EMAIL_BULK_RATE_PER_SECOND: z.coerce.number().positive().max(50).default(5),
    // Public bucket for images in composed emails (only email/* is public).
    EMAIL_ASSETS_BUCKET: z.string().min(1).default('collabute-email-assets'),
    EMAIL_ASSETS_REGION: z.string().min(1).default('us-east-1'),
    // Internal inbox notified once when a platform user is created.
    SIGNUP_NOTIFY_EMAIL: z.string().email().default('behrooz@collabute.com'),
    // Sender of the founder welcome note and 3-day follow-up to new users.
    // Its domain must be a verified SES identity; replies go to the reply-to.
    FOUNDER_EMAIL_ADDRESS: z.string().email().default('behrooz@collabute.ai'),
    FOUNDER_EMAIL_REPLY_TO: z.string().email().default('behrooz@collabute.com'),
    FOUNDER_EMAIL_NAME: z.string().min(1).default('Behrooz'),

    // Internal service authentication (for service-to-service calls)
    INTERNAL_SERVICE_KEY: z.string().min(32).optional(),

    // Google OAuth (for calendar integration)
    GOOGLE_CLIENT_ID: z.string().min(1).optional(),
    GOOGLE_CLIENT_SECRET: z.string().min(1).optional(),
    // Hosted browser and mobile OAuth use a web application client, while the
    // desktop app retains its loopback client credentials above.
    GOOGLE_WEB_CLIENT_ID: z.string().min(1).optional(),
    GOOGLE_WEB_CLIENT_SECRET: z.string().min(1).optional(),
    // Dedicated Calendar credentials for new hosted browser/mobile grants.
    // GOOGLE_WEB_* remains available to refresh previously-issued hosted tokens.
    GOOGLE_CALENDAR_WEB_CLIENT_ID: z.string().min(1).optional(),
    GOOGLE_CALENDAR_WEB_CLIENT_SECRET: z.string().min(1).optional(),
    // Reserved for the separately authorized Gmail flow. Do not add Gmail
    // scopes to the Calendar grant or reuse its refresh token.
    GOOGLE_GMAIL_WEB_CLIENT_ID: z.string().min(1).optional(),
    GOOGLE_GMAIL_WEB_CLIENT_SECRET: z.string().min(1).optional(),
    // Comma-separated WorkOS identities that can use the private Gmail demo.
    // Leave empty outside the tightly-controlled verification demo.
    GMAIL_DEMO_ALLOWED_WORKOS_EMAILS: z.string().default(''),

    // Microsoft OAuth (for Outlook calendar integration)
    MICROSOFT_CLIENT_ID: z.string().min(1).optional(),
    MICROSOFT_CLIENT_SECRET: z.string().min(1).optional(),
    MICROSOFT_TENANT_ID: z.string().min(1).default('common'),

    // Calendly OAuth (booking source, user scope only)
    CALENDLY_CLIENT_ID: z.string().min(1).optional(),
    CALENDLY_CLIENT_SECRET: z.string().min(1).optional(),
    // App-level webhook signing key Calendly issues to OAuth apps. Accepted in
    // addition to the per-subscription signing key.
    CALENDLY_WEBHOOK_SIGNING_KEY: z.string().min(1).optional(),

    // Cal.com Cloud OAuth (booking source)
    CALCOM_CLIENT_ID: z.string().min(1).optional(),
    CALCOM_CLIENT_SECRET: z.string().min(1).optional(),
    // Off until Cal.com approves the OAuth client; clients hide Cal.com while off.
    CALCOM_ENABLED: z
      .union([z.string(), z.boolean()])
      .optional()
      .transform((value) => {
        if (typeof value === 'boolean') return value;
        if (!value) return false;
        return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
      }),

    // Public https base URL for provider webhooks. Falls back to APP_URL, then API_URL.
    CALENDAR_WEBHOOK_BASE_URL: z.string().url().optional(),

    // Notion OAuth (for AI agent workspace access)
    NOTION_CLIENT_ID: z.string().min(1).optional(),
    NOTION_CLIENT_SECRET: z.string().min(1).optional(),
    NOTION_OAUTH_REDIRECT_URI: z.string().url().optional(),

    // Redis (for integration codes, caching)
    REDIS_URL: z.string().url().optional(),

    // OpenRouter (all text-generation and embedding model access)
    OPENROUTER_API_KEY: z.string().min(1).optional(),
    // Vercel AI Gateway — ephemeral streaming transcription tokens and schedule icons
    AI_GATEWAY_API_KEY: z.string().min(1).optional(),
    // Flow dictation clean-up (api/ai/dictation-clean). Overrides DICTATION_CLEAN_MODEL in
    // model-constants.ts. Requests always ask AI Gateway for zero-data-retention providers only.
    DICTATION_CLEAN_MODEL: z.string().min(1).optional(),
    // Obvee realtime voice (api/ai/realtime-voice-token). Model must be on the
    // zero-data-retention allow-list in realtime-voice.service.ts; default
    // spacexai/grok-voice-3.0. Empty voice name = the model's default voice.
    REALTIME_VOICE_MODEL: z.string().optional(),
    REALTIME_VOICE_NAME: z.string().optional(),
    // ElevenLabs — spoken replies for the voice agent (api/ai/tts)
    ELEVENLABS_API_KEY: z.string().min(1).optional(),
    ELEVENLABS_VOICE_ID: z.string().min(1).optional(),
    ELEVENLABS_TTS_MODEL: z.string().min(1).optional(),
    // TypeSafe Jev — structured judgments (live coach trial). Optional; heuristic fallback if unset.
    TYPESAFE_API_KEY: z.string().min(1).optional(),
    POSTHOG_PROJECT_API_KEY: z.string().optional(),
    POSTHOG_HOST: z.string().url().optional(),
    // Shared secret PostHog Workflows send on lifecycle nudge webhooks.
    // Endpoint fails closed when unset — does not block process boot.
    POSTHOG_LIFECYCLE_WEBHOOK_SECRET: z.string().min(16).optional(),
    POSTHOG_MCP_URL: z.string().url().default('https://mcp.posthog.com/mcp'),
    POSTHOG_OAUTH_ISSUER: z.string().url().default('https://oauth.posthog.com'),
    POSTHOG_OAUTH_REDIRECT_URI: z.string().url().optional(),
    POSTHOG_OAUTH_SCOPES: z
      .string()
      .default(
        [
          'openid',
          'profile',
          'email',
          'user:read',
          'organization:read',
          'project:read',
          'dashboard:read',
          'insight:read',
          'query:read',
          'error_tracking:read',
          'llm_analytics:read',
          'web_analytics:read',
        ].join(' '),
      ),
    POSTHOG_MCP_RESULT_MAX_BYTES: z.coerce
      .number()
      .int()
      .min(10_000)
      .max(2_000_000)
      .default(500_000),
    POSTHOG_MCP_HTTP_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(60_000).default(45_000),

    // Per-user remote MCP connectors (Linear, Atlassian, ...). Redirect URIs are
    // `${base}/api/mcp-connectors/<provider>/oauth/callback`; base defaults to APP_URL.
    MCP_CONNECTORS_REDIRECT_BASE_URL: z.string().url().optional(),
    MCP_CONNECTORS_HTTP_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(60_000).default(30_000),
    MCP_CONNECTORS_RESULT_MAX_BYTES: z.coerce
      .number()
      .int()
      .min(10_000)
      .max(2_000_000)
      .default(500_000),
    MCP_CONNECTORS_TOOLS_CACHE_TTL_MS: z.coerce
      .number()
      .int()
      .min(0)
      .max(3_600_000)
      .default(300_000),

    // S3 Storage (for file uploads)
    S3_ENDPOINT: z.string().url().optional(),
    S3_REGION: z.string().optional(),
    S3_URL_STYLE: z.enum(['path', 'virtual-host']).default('path'),
    S3_ACCESS_KEY: z.string().optional(),
    S3_SECRET_KEY: z.string().optional(),
    S3_DOCUMENTS_BUCKET: z.string().optional(),
    S3_FEEDBACK_BUCKET: z.string().optional(),
    S3_PUBLIC_URL: z.string().url().optional(),

    // API URL (for external API calls)
    API_URL: z.string().url().optional(),

    // MCP OAuth (interactive auth for MCP clients)
    MCP_OAUTH_ISSUER: z.string().url().optional(),
    MCP_OAUTH_JWT_SECRET: z.string().min(32).optional(),
    MCP_OAUTH_AUTH_CODE_TTL_SECONDS: z.coerce.number().int().min(60).max(1800).default(300),
    MCP_OAUTH_ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
    MCP_OAUTH_REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(30),
    MCP_OAUTH_DEVICE_CODE_TTL_SECONDS: z.coerce.number().int().min(120).max(1800).default(600),
    MCP_AUDIT_RETENTION_DAYS: z.coerce.number().int().min(90).max(730).default(365),

    // Token encryption (shared with task-service — must use same key)
    ENCRYPTION_KEY: z.string().min(32),

    // Linear OAuth (shared between user integration and agent)
    LINEAR_CLIENT_ID: z.string().optional(),
    LINEAR_CLIENT_SECRET: z.string().optional(),

    // Photon (@spectrum-ts) iMessage agent. Without a project id and secret the
    // iMessage API reports `configured: false` and sends return
    // `integration_not_configured`. SPECTRUM_* and PROJECT_* are the fallback
    // names the communication service accepted.
    PHOTON_PROJECT_ID: z.string().optional(),
    PHOTON_PROJECT_SECRET: z.string().optional(),
    SPECTRUM_PROJECT_ID: z.string().optional(),
    SPECTRUM_PROJECT_SECRET: z.string().optional(),
    PROJECT_ID: z.string().optional(),
    PROJECT_SECRET: z.string().optional(),
    PHOTON_IMESSAGE_PHONE_NUMBER: z.string().optional(),

    // Jira OAuth (Atlassian Cloud)
    JIRA_CLIENT_ID: z.string().optional(),
    JIRA_CLIENT_SECRET: z.string().optional(),

    // Vercel OAuth (org-level integration)
    VERCEL_CLIENT_ID: z.string().optional(),
    VERCEL_CLIENT_SECRET: z.string().optional(),
    VERCEL_OAUTH_REDIRECT_URI: z.string().url().optional(),
    VERCEL_OAUTH_SCOPES: z.string().optional(),
    VERCEL_INTEGRATION_SLUG: z.string().optional(),
    VERCEL_MARKETPLACE_LINKING_ENABLED: z
      .union([z.string(), z.boolean()])
      .optional()
      .transform((value) => {
        if (typeof value === 'boolean') return value;
        if (!value) return false;
        const normalized = value.trim().toLowerCase();
        return ['1', 'true', 'yes', 'on'].includes(normalized);
      }),
    VERCEL_PENDING_LINK_TTL_SECONDS: z.coerce.number().int().min(60).max(86400).default(600),

    // GitHub App (org or selected-repo install). Required for GitHub connect UI.
    GITHUB_APP_ID: z.string().min(1).optional(),
    GITHUB_APP_CLIENT_ID: z.string().min(1).optional(),
    GITHUB_APP_CLIENT_SECRET: z.string().min(1).optional(),
    /** PEM content of the GitHub App private key. Multiline or `\n`-escaped. */
    GITHUB_APP_PRIVATE_KEY: z.string().min(1).optional(),
    GITHUB_APP_WEBHOOK_SECRET: z.string().min(1).optional(),

    // Stripe Billing
    STRIPE_SECRET_KEY: z.string().min(1).optional(),
    STRIPE_WEBHOOK_SECRET: z.string().min(1).optional(),
    STRIPE_PRO_MONTHLY_PRICE_ID: z.string().min(1).optional(),
    STRIPE_PRO_ANNUAL_PRICE_ID: z.string().min(1).optional(),
    STRIPE_BUSINESS_MONTHLY_PRICE_ID: z.string().min(1).optional(),
    STRIPE_BUSINESS_ANNUAL_PRICE_ID: z.string().min(1).optional(),
    // Personal plans (BILLING_V2=1). Flat monthly prices, one subscription per user.
    BILLING_V2: z.string().optional(),
    STRIPE_LITE_MONTHLY_PRICE_ID: z.string().min(1).optional(),
    STRIPE_PRO_MONTHLY_PRICE_ID_V2: z.string().min(1).optional(),
    STRIPE_ULTRA_MONTHLY_PRICE_ID: z.string().min(1).optional(),
    /** One-time price for one Obvee credit pack (10 minutes). */
    STRIPE_OBVEE_CREDITS_PRICE_ID: z.string().min(1).optional(),
    /** One-time $2 fee charged when a 7-day trial starts. */
    STRIPE_TRIAL_FEE_PRICE_ID: z.string().min(1).optional(),
    // Affiliate payouts. Managed Payments accounts can't be Connect platforms, so
    // payouts come from a separate Stripe account with Connect enabled.
    STRIPE_CONNECT_SECRET_KEY: z.string().min(1).optional(),
    STRIPE_CONNECT_COUNTRY: z.string().length(2).default('US'),

    // AppSumo Licensing API v2. Unset: the webhook answers 503 and OAuth activation is unavailable.
    /** Partner API key; signs webhooks (X-Appsumo-Signature). */
    APPSUMO_PRIVATE_KEY: z.string().min(1).optional(),
    APPSUMO_CLIENT_ID: z.string().min(1).optional(),
    APPSUMO_CLIENT_SECRET: z.string().min(1).optional(),

    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),

    // Request-path caches (per-instance, in-memory). 0 disables a cache —
    // a no-deploy rollback lever.
    SESSION_CACHE_TTL_MS: z.coerce.number().int().min(0).max(300_000).default(30_000),
    ENTITLEMENT_CACHE_TTL_MS: z.coerce.number().int().min(0).max(300_000).default(30_000),

    // APNs (iOS push) — token-based auth with a .p8 key. All four must be set
    // for push delivery to be enabled; otherwise the producer silently no-ops.
    APNS_TEAM_ID: z.string().min(1).optional(),
    APNS_KEY_ID: z.string().min(1).optional(),
    /** PEM content of the .p8 file. Multiline OR `\n`-escaped single line is accepted. */
    APNS_KEY_PEM: z.string().min(1).optional(),
    APNS_BUNDLE_ID: z.string().min(1).optional(),
    /** `api.push.apple.com` for production; defaults to sandbox. */
    APNS_HOST: z
      .enum(['api.push.apple.com', 'api.sandbox.push.apple.com'])
      .default('api.sandbox.push.apple.com'),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === 'production' && !env.INTERNAL_SERVICE_KEY) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['INTERNAL_SERVICE_KEY'],
        message: 'INTERNAL_SERVICE_KEY is required in production',
      });
    }
  });

export type Config = z.infer<typeof ConfigSchema>;
