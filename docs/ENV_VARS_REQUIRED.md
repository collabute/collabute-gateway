# Gateway Environment Variables

## Build-Time Requirements

**No environment variables are required during build.**

The build process (`pnpm run build`) only compiles TypeScript and doesn't access environment variables. The Dockerfile doesn't require any env vars during the build stage.

## Runtime Requirements

Environment variables are validated when the application starts (via `ConfigService`), not during build.

### Required Environment Variables

These must be set for the application to start successfully:

1. **`DATABASE_URL`** (required)
   - PostgreSQL connection string
   - Example: `postgresql://user:password@host:5432/database` <!-- trufflehog:ignore -->

2. **`WORKOS_API_KEY`** (required)
   - WorkOS API key for authentication
   - Example: `sk_test_...` or `sk_live_...`

3. **`WORKOS_CLIENT_ID`** (required)
   - WorkOS client ID
   - Example: `client_...`

4. **`WORKOS_COOKIE_PASSWORD`** (required, minimum 32 characters)
   - Password for encrypting session cookies
   - Must be at least 32 characters long

5. **`WORKOS_WEBHOOK_SECRET`** (required)
   - WorkOS webhook signing secret for verifying webhook requests
   - Example: `whsec_...`

### Optional Environment Variables

These have defaults or are only needed for specific features:

#### Service URLs (optional - defaults in routes.json)
- `MEETING_SERVICE_URL` - URL for meeting service
- `TASK_SERVICE_URL` - URL for task service
- `COMMUNICATION_SERVICE_URL` - URL for communication service

#### Application URLs (optional)
- `FRONTEND_URL` - Frontend URL for CORS (defaults if not set)
- `APP_URL` - Gateway's own URL for OAuth callbacks (defaults if not set)

#### Legacy Configuration (optional, has defaults)
- `BACKEND_URL` - Legacy backend URL (default: `http://localhost:3000`)
- `BACKEND_TIMEOUT` - Request timeout in ms (default: `30000`)

#### Internal Service Authentication (optional)
- `INTERNAL_SERVICE_KEY` - Shared secret for service-to-service auth (min 32 chars)

#### Google OAuth (optional - only if using calendar integration)
- `GOOGLE_CLIENT_ID` - Google OAuth client ID
- `GOOGLE_CLIENT_SECRET` - Google OAuth client secret
- `GOOGLE_WEB_CLIENT_ID` / `GOOGLE_WEB_CLIENT_SECRET` - legacy hosted OAuth
  client credentials, retained to refresh tokens issued before Calendar moved
  to a dedicated web client
- `GOOGLE_CALENDAR_WEB_CLIENT_ID` / `GOOGLE_CALENDAR_WEB_CLIENT_SECRET` -
  dedicated browser/mobile Calendar OAuth client used for new connections
- `GOOGLE_GMAIL_WEB_CLIENT_ID` / `GOOGLE_GMAIL_WEB_CLIENT_SECRET` - reserved
  for a future, separately-authorized Gmail integration; do not combine it
  with Calendar tokens or scopes
- `GMAIL_DEMO_ALLOWED_WORKOS_EMAILS` - comma-separated WorkOS email allowlist
  for the private Gmail verification demo; leave empty for everyone else

#### Microsoft OAuth (optional - only if using Outlook calendar integration)
- `MICROSOFT_CLIENT_ID` - Microsoft Entra app client ID
- `MICROSOFT_CLIENT_SECRET` - Microsoft Entra app client secret
- `MICROSOFT_TENANT_ID` - OAuth tenant, defaults to `common` for work and personal accounts
- Azure redirect URI must be registered as a **Web** redirect:
  `${APP_URL}/api/microsoft-oauth/oauth/callback`
- Desktop completion returns through the Collabute app protocol after the gateway stores tokens.

#### Vercel OAuth (optional - required for Vercel integration)
- `VERCEL_CLIENT_ID` - Vercel OAuth client ID
- `VERCEL_CLIENT_SECRET` - Vercel OAuth client secret
- `VERCEL_INTEGRATION_SLUG` - Marketplace integration slug used for install URL generation
- `VERCEL_OAUTH_REDIRECT_URI` - Optional callback override (defaults to `${APP_URL}/api/vercel/oauth/callback`)
- `VERCEL_MARKETPLACE_LINKING_ENABLED` - Optional flag for pending-link claim flow (`true`/`false`)
- `VERCEL_PENDING_LINK_TTL_SECONDS` - Optional pending-link TTL in seconds (default: `600`)
- `INTERNAL_SERVICE_KEY` - Required (min 32 chars) when Vercel OAuth is enabled

#### GitHub App (optional - required for GitHub connect and PR webhooks)
- `GITHUB_APP_ID` - Numeric GitHub App ID
- `GITHUB_APP_CLIENT_ID` - GitHub App OAuth client ID
- `GITHUB_APP_CLIENT_SECRET` - GitHub App OAuth client secret
- `GITHUB_APP_PRIVATE_KEY` - App private key PEM (multiline or `\n`-escaped)
- `GITHUB_APP_WEBHOOK_SECRET` - Webhook signing secret
- Register webhook URL `${APP_URL}/api/github/webhook` and both callback + Setup URL `${APP_URL}/api/github/oauth/callback`
- Cursor, Tembo, and Devin are customer BYO API keys (no gateway env). See `docs/coding-agent-onboarding.md`

#### Redis (optional - only if using Redis features)
- `REDIS_URL` - Redis connection URL

#### Context Graph (optional - only if using memory graph features)
- `GRAPH_DB_URI` - AWS Memgraph Bolt URI, for example `bolt://100.56.133.25:7687`
- `GRAPH_DB_USERNAME` - Memgraph username, if auth is enabled
- `GRAPH_DB_PASSWORD` - Memgraph password, if auth is enabled
- `MEMORY_STORE_BACKEND` - where Flow's per-user memories live: `memgraph` (default for this release, the old AgentMemory nodes) or `postgres` (`user_memories`, set once the Memgraph copy has run and verified; also enables the MCP `memory.list/read/write/delete` tools). See `docs/memgraph-memory-copy.md`

#### OpenRouter (optional - only if using AI features)
- `OPENROUTER_API_KEY` - OpenRouter API key for all text-generation and embedding calls
- Text generation is pinned to `anthropic/claude-haiku-5.5`
- Embeddings use `openai/text-embedding-3-large`

#### Vercel AI Gateway (optional - voice tokens and schedule icons)
- `AI_GATEWAY_API_KEY` - Vercel AI Gateway API key for ephemeral STT tokens and schedule image generation

#### S3 Storage (optional - only if using file uploads)
- `S3_ENDPOINT` - S3 endpoint URL
- `S3_REGION` - S3 region (default: `auto`)
- `S3_ACCESS_KEY` - S3 access key ID
- `S3_SECRET_KEY` - S3 secret access key
- `S3_FEEDBACK_BUCKET` - S3 bucket name (default: `feedback-attachments`)
- `S3_PUBLIC_URL` - Public URL base for S3 files

#### API URL (optional)
- `API_URL` - External API URL for API calls

#### Logging (optional, has default)
- `LOG_LEVEL` - Log level: `fatal`, `error`, `warn`, `info`, `debug`, `trace` (default: `info`)

#### Environment (optional, has default)
- `NODE_ENV` - Environment: `development`, `production`, `test` (default: `development`)
- `PORT` - Port to listen on (default: `8080`)

## AWS Deployment

Deployed config lives in SSM Parameter Store under `/collabute/{prod,dev}/gateway/` (managed from `collabute-infra`). Infra sets the internal service URLs, `REDIS_URL`, `INNGEST_*`, and `PORT` itself. Beyond those, you only need the **5 required variables**:

1. `DATABASE_URL` - Neon connection string for the runtime role
2. `WORKOS_API_KEY` - Your WorkOS API key
3. `WORKOS_CLIENT_ID` - Your WorkOS client ID
4. `WORKOS_COOKIE_PASSWORD` - A secure 32+ character password
5. `WORKOS_WEBHOOK_SECRET` - WorkOS webhook signing secret

All other variables are optional and only needed if you're using those specific features.

## Validation

The application validates all environment variables at startup using Zod schema validation. If any required variable is missing or invalid, the application will fail to start with a clear error message listing the validation issues.
