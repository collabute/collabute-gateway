# Collabute MCP Technical Documentation

## Purpose

Collabute MCP exposes a standardized tool/resource interface for external AI agents (Codex, Cursor, Claude, etc.) while keeping identity, policy, and integration access centralized in Collabute.

## Core Principles

- MCP is a capability layer, not a replacement LLM.
- External agents own user interaction and final response generation.
- All integration access flows through Collabute services.
- Tenant isolation and permission checks are enforced server-side.
- Prefer read operations first; gate writes through controlled flows.

## Runtime Architecture

```mermaid
flowchart LR
    U["User"] --> A["External Agent (Codex/Cursor/Claude)"]
    A --> M["Collabute MCP Endpoint"]
    M --> G["Gateway Services"]
    G --> C["Context & Retrieval"]
    G --> L["Linear Data"]
    G --> S["Slack Data"]
    G --> V["Vercel Data"]
    L --> LP["Linear API"]
    S --> SP["Slack API"]
    V --> VP["Vercel API"]
```

## Responsibility Boundaries

### External agent

- Interprets user intent
- Decides which MCP tools to call
- Composes final answer
- Handles conversational UX

### Collabute MCP

- Authenticates client token
- Resolves user + org scope
- Authorizes integration access by role/policy
- Fetches and normalizes data
- Returns structured tool/resource outputs
- Emits audit and telemetry events

## Interaction Lifecycle

1. Agent receives a user request.
2. Agent classifies intent (memory lookup, integration lookup, action request).
3. Agent calls MCP tools/resources.
4. MCP validates auth and scope.
5. MCP queries Collabute systems and integration adapters.
6. MCP returns normalized payload with provenance/freshness metadata.
7. Agent synthesizes final response.
8. If mutation requested, agent calls proposal/approved action flow.

## "When to Use MCP" Policy (for Agent Instructions)

Use MCP when:

- Request is org-specific.
- Request references meetings, decisions, tasks, deployments, Slack activity.
- Request needs latest state (time-sensitive data).
- Request needs source-backed/provenance-aware output.

Do not require MCP when:

- Task is generic and not org-dependent.
- User asks for pure writing without external context.

## Suggested Tool Categories

- Memory and retrieval
  - `memory.search`
  - `memory.get_bundle`
- Linear
  - `linear.search_tasks`
  - `linear.get_task`
- Slack
  - `slack.search_threads`
  - `slack.list_suggestions`
- Vercel
  - `vercel.list_projects`
  - `vercel.list_deployments`
  - `vercel.get_deployment`
- Controlled write path
  - `memory.propose_write`
  - `integration.propose_action`

## Output Contract Guidance

Every tool response should include:

- Stable identifiers
- Provider/source
- Last-updated timestamp
- Org-scoped visibility metadata
- Human-usable title/summary fields
- Optional trace/provenance references

This keeps downstream agent behavior predictable and reduces prompt-level ambiguity.

## Authentication and Authorization Model

Current model (OAuth-first, PAT disabled for MCP):

- OAuth 2.1 style authorization code + PKCE for interactive clients.
- Device flow fallback for CLI/headless flows.
- Access tokens are opaque and stored hashed at rest.
- Refresh tokens are rotated and stored hashed at rest.
- Every token is bound to exactly one user and one organization.
- Role-based checks and integration checks run on every tool call.

Security requirements:

- Never expose provider secrets to clients.
- Enforce org boundary on every query.
- Redact sensitive fields before returning responses.
- Log tool calls with request id, user id, org id, tool name, latency, status.

## Write Safety Model

Recommended v1 behavior:

- Read-first, proposal-based writes.
- No direct high-impact mutations from external agents by default.
- Approval workflow for proposed actions.
- Full audit trail for state transitions.

## Failure Model and Agent Handling

MCP should return structured errors (e.g. auth, forbidden, not connected, validation, upstream timeout). Agents should:

1. Surface clear user-facing fallback text.
2. Avoid inventing missing data.
3. Suggest next action (connect integration, adjust scope, retry later).

## MCP Endpoints (Production Shape)

- `GET /api/mcp`: returns `405 Method Not Allowed` because Collabute uses stateless Streamable HTTP and does not offer a server-initiated SSE stream.
- `POST /api/mcp`: JSON-RPC MCP endpoint (OAuth bearer required).
- `GET /.well-known/oauth-protected-resource`: origin-level protected resource metadata.
- `GET /api/mcp/.well-known/oauth-protected-resource`: path-level protected resource metadata.
- `GET /api/mcp/.well-known/oauth-authorization-server`: OAuth authorization server metadata.
- `GET /api/mcp/oauth/authorize`: browser consent page (auth code + PKCE).
- `POST /api/mcp/oauth/token`: token exchange (`authorization_code`, `device_code`, `refresh_token`).
- `POST /api/mcp/oauth/device/start`: start device flow.
- `GET|POST /api/mcp/oauth/device/approve`: user approval flow.

## Railway Dev Verification

Assume `BASE_URL=https://collabute-gateway-dev.up.railway.app`.

1. Protected resource metadata:

```bash
curl -sS ${BASE_URL}/.well-known/oauth-protected-resource | jq
curl -sS ${BASE_URL}/api/mcp/.well-known/oauth-protected-resource | jq
```

2. Authorization server metadata:

```bash
curl -sS ${BASE_URL}/api/mcp/.well-known/oauth-authorization-server | jq
```

3. Unauthenticated MCP call must be `401` with a `WWW-Authenticate` resource-metadata challenge:

```bash
curl -i -sS ${BASE_URL}/api/mcp -X POST \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  --data '{"jsonrpc":"2.0","id":1,"method":"ping"}'
```

## Client Setup (Primary Targets)

### Claude Code

```bash
claude mcp add --transport http collabute https://collabute-gateway-dev.up.railway.app/api/mcp
```

Then start a Claude Code session and run `/mcp` once to complete OAuth.

### Codex CLI

```bash
codex mcp add collabute --url https://collabute-gateway-dev.up.railway.app/api/mcp
```

Then connect from the MCP menu/flow and complete OAuth in browser.

### Hermes Agent

```bash
hermes mcp add collabute --url https://collabute-gateway-dev.up.railway.app/api/mcp --auth oauth
hermes mcp login collabute
hermes mcp test collabute
```

Hermes uses OAuth 2.1 with PKCE, dynamic client registration, protected-resource discovery, and a loopback callback. In a headless environment, use Hermes' paste-back or SSH-forwarded callback flow.

### Cursor

Use Cursor MCP server settings to add:

- Name: `collabute`
- URL: `https://collabute-gateway-dev.up.railway.app/api/mcp`
  Cursor will initiate OAuth on first tool use.

## Operational Requirements

- Observability: per-tool success/error/latency metrics.
- Caching: provider reads with conservative TTL.
- Rate limiting: per token/client limits.
- Compatibility: one canonical schema shared across all client packs.

## Integration Strategy

Do not let external agents call provider APIs directly.

Preferred model:

- Provider adapters remain in Collabute.
- MCP returns normalized entities.
- Policy and governance stay centralized.

## Reference Implementation Notes in This Repo

Relevant existing foundations:

- Retrieval and memory search endpoints in gateway insights module.
- Internal context injection and traces in context graph services.
- Integration authorization patterns via permissions service.
- Existing integration data schemas for Slack, external tasks (Linear), and Vercel linkage.

This allows introducing MCP as an interface layer without re-architecting core data systems.

## Adoption Plan (Technical)

1. Define and freeze MCP contracts.
2. Ship read-only tools for memory + Slack + Linear + Vercel.
3. Add proposal-based write tools and approval APIs.
4. Add agent-specific instruction packs for Codex/Cursor/Claude.
5. Run pilot rollout with telemetry and policy tuning.
