# Collabute AI Gateway

API Gateway for Collabute AI platform with authentication and routing capabilities.

## Features

- **Session-based Authentication**: WorkOS session validation with encryption
- **Request Routing**: Static route registry with public/protected route management
- **Request Proxying**: HTTP request forwarding to backend services
- **Error Handling**: Standardized error response format
- **CORS Support**: Configurable CORS for web and desktop clients
- **Health Checks**: Gateway and backend service health monitoring
- **SOLID Architecture**: Clean separation of concerns with dependency injection

## Tech Stack

- NestJS 11
- TypeScript (strict mode)
- Drizzle ORM + PostgreSQL
- Zod for validation
- WorkOS for authentication
- Jest for testing (80%+ coverage)

## Project Structure

```
src/
├── config/                 # Environment configuration with Zod validation
├── database/              # Database connection and schema
├── session/               # Session validation and enrichment
│   ├── interfaces/        # ISessionValidator, ISessionEnricher
│   └── services/          # WorkOS session validator, enricher, extractor
├── routing/               # Route registry and matching
│   ├── interfaces/        # IRouteRegistry
│   ├── services/          # Static route registry
│   └── config/            # routes.json configuration
├── proxy/                 # HTTP request proxying
│   ├── interfaces/        # IBackendProxy
│   └── services/          # HTTP proxy service
├── common/                # Shared guards, filters, interceptors
│   ├── guards/            # AuthGuard
│   ├── filters/           # GatewayExceptionFilter
│   ├── interceptors/      # CORS, Logging
│   └── decorators/        # @Public(), @CurrentUser()
├── gateway/               # Main gateway controller
├── health/                # Health check endpoints
└── main.ts                # Bootstrap




```

## Installation

```bash
pnpm install
```

## Configuration

Copy `.env.example` to `.env` and configure:

```env
DATABASE_URL=postgresql://...
WORKOS_API_KEY=sk_...
WORKOS_CLIENT_ID=client_...
WORKOS_COOKIE_PASSWORD=<32+ characters>
WORKOS_WEBHOOK_SECRET=whsec_...
BACKEND_URL=http://localhost:3000
BACKEND_TIMEOUT=30000
```

## Gateway Service Workflow

Request
↓
LoggingInterceptor (logs incoming request)
↓
CorsInterceptor (sets CORS headers)
↓
AuthGuard
├→ StaticRouteRegistryService (checks if route is public)
├→ SessionExtractionService (extracts token from cookie/header)
├→ WorkOSSessionValidatorService
│ └→ DrizzleService (queries users table)
└→ SessionEnricherService
└→ DrizzleService (queries users, slackIdentities, member tables)
↓
GatewayController
↓
HttpProxyService
├→ StaticRouteRegistryService (gets backend URL & timeout)
└→ fetch() to backend service
↓
Response
↓
LoggingInterceptor (logs response with duration)

## Running the Gateway

### Local Development (without Docker)

```bash
# Development
pnpm run start:dev

# Production
pnpm run build
pnpm run start:prod
```

### Docker

#### Production Mode

```bash
# Build and run with Docker Compose
docker-compose up -d

# View logs
docker-compose logs -f gateway

# Stop services
docker-compose down
```

#### Development Mode

```bash
# Build and run development environment
docker-compose -f docker-compose.dev.yml up -d

# View logs
docker-compose -f docker-compose.dev.yml logs -f gateway-dev

# Stop services
docker-compose -f docker-compose.dev.yml down
```

#### Full Stack Local (`pnpm run local`)

Runs gateway, meeting, task, communication, and Inngest services via Docker.
It does **not** start local Postgres/Redis; it expects cloud-backed `DATABASE_URL` and `REDIS_URL` from your env files:

```bash
pnpm run local
```

**Clean restart** (use when you hit `EADDRINUSE` or port conflicts):

```bash
pnpm run local:clean
```

This runs `docker compose down` first to release ports, then starts fresh.

**Workflow tip:** When editing gateway code while the stack is under load, Nest watch mode can trigger restarts that race with the old process. If you see `EADDRINUSE` or `ForkTsCheckerWebpackPlugin` OOM errors, stop the stack (Ctrl+C), wait a few seconds, then run `pnpm run local:clean` for a clean start.

#### Build Docker Image Only

```bash
# Build production image
docker build -t collabute-gateway:latest .

# Build development image
docker build -f Dockerfile.dev -t collabute-gateway:dev .

# Run standalone container
docker run -p 3000:3000 --env-file .env collabute-gateway:latest
```

## Testing

```bash
# Unit tests
pnpm test

# Coverage (requires 80%+)
pnpm run test:cov

# E2E tests
pnpm run test:e2e
```

## Architecture

### Session Validation Flow

1. Extract session token from cookie or Bearer header
2. Validate and decrypt session using WorkOS
3. Enrich user with organization membership and Slack identity
4. Attach enriched user to request

### Request Flow

1. Request arrives at gateway
2. CORS interceptor sets headers
3. Logging interceptor tracks request
4. AuthGuard validates session (unless public route)
5. Gateway controller proxies to backend
6. Response returned to client

### Public Routes

Configured in `src/routing/config/routes.json`:

- `/health`, `/healthz`, `/gateway-health`
- `/api/auth/*` (all auth endpoints)
- OAuth callbacks
- Inngest webhooks

## SOLID Principles

- **Single Responsibility**: Each service has one responsibility (extraction, validation, enrichment, routing, proxying)
- **Open/Closed**: Use interfaces (ISessionValidator, IRouteRegistry, IBackendProxy) for extensibility
- **Liskov Substitution**: All implementations fully honor their interface contracts
- **Interface Segregation**: Small, focused interfaces (ISessionValidator vs ISessionEnricher)
- **Dependency Inversion**: Services depend on abstractions, not concretions

## Error Response Format

```json
{
  "success": false,
  "error": {
    "code": "UNAUTHORIZED",
    "message": "Invalid or expired session",
    "details": {}
  },
  "timestamp": "2025-12-28T...",
  "path": "/api/meetings"
}
```

## Health Endpoints

- `GET /healthz` - Simple liveness probe
- `GET /gateway-health` - Detailed health check (database + backend)

## License

MIT
