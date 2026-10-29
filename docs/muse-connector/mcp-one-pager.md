# Collabute MCP — Muse reviewer one-pager

Production surface. Do not use DEV URLs (`api-dev.collabute.ai`).

## Endpoint

| Item | Value |
| --- | --- |
| MCP | `https://api.collabute.ai/api/mcp` |
| Transport | Streamable HTTP (`POST` JSON-RPC). `GET /api/mcp` returns `405` (no SSE stream). |
| Auth | OAuth 2.1 authorization code + PKCE (`S256`). Device flow for headless clients. |
| Client registration | `POST /api/mcp/oauth/register` (`token_endpoint_auth_method=none`) |
| Redirect URIs | Any `https:` URL, localhost HTTP, or a native app scheme |

Discovery:

- `https://api.collabute.ai/.well-known/oauth-protected-resource`
- `https://api.collabute.ai/api/mcp/.well-known/oauth-protected-resource`
- `https://api.collabute.ai/api/mcp/.well-known/oauth-authorization-server`
- `https://api.collabute.ai/.well-known/oauth-authorization-server`

Human docs: https://docs.collabute.ai/developers and https://docs.collabute.ai/integrations/coding-tools

Consent: user signs in, sees requested scopes, approves or denies. Tokens bind to one user and one organization. Provider secrets never leave Collabute.

## Default Muse consent (read-heavy)

Grant these on first connect:

`memory:read meeting:read linear:read jira:read slack:read calendar:read gmail:read vercel:read github:read posthog:read notion:read write:propose`

Leave off by default: `meeting:write`, `calendar:write`, `notion:write`.

## Tool + scope matrix

| Tool | Scope | Kind |
| --- | --- | --- |
| `system.ping` | none | read |
| `memory.search` | `memory:read` | read |
| `memory.get_bundle` | `memory:read` | read |
| `meeting.list_recent` | `meeting:read` | read |
| `meeting.get` | `meeting:read` | read |
| `meeting.get_transcript` | `meeting:read` | read |
| `meeting.delete` | `meeting:write` | write / destructive |
| `linear.*` (the user's Linear MCP connector) | `linear:read` / `linear:write` | read / write |
| `jira.search_tasks` / `jira.get_task` | `jira:read` | read |
| `slack.search_threads` / `slack.list_suggestions` | `slack:read` | read |
| `calendar.list_events` | `calendar:read` | read |
| `calendar.create_event` / `calendar.update_event` | `calendar:write` | write |
| `gmail.get_profile` / `list_labels` / `search_messages` / `get_message` / `get_thread` / `get_attachment` | `gmail:read` | read |
| `vercel.list_projects` / `list_deployments` / `get_deployment` | `vercel:read` | read |
| `github.list_repositories` / `search_issues` / `get_issue` / `search_pull_requests` / `get_pull_request` / `get_file` / `list_workflow_runs` | `github:read` | read |
| `github.propose_action` | `write:propose` | propose |
| `posthog.*` (projects, dashboards, insights, analytics, errors, docs) | `posthog:read` | read |
| `notion.search` / `get_page` / `get_data_source` / `query_data_source` | `notion:read` | read |
| `notion.create_page` / `append_to_page` / `update_page_properties` | `notion:write` | write |
| `memory.propose_write` | `write:propose` | propose |
| `coding.propose_implementation` | `write:propose` | propose |
| `integration.propose_action` | `write:propose` | propose |
| `meeting.propose_task_from_meeting` | `write:propose` | propose |

`tools/list` is the live source of truth. Tools hide when the grant lacks the scope.

## Golden utterances

See [pitch.md](./pitch.md). Reviewers should get non-empty data from the seeded tenant in [reviewer-tenant.md](./reviewer-tenant.md).

## Error contract

Unauthenticated `POST /api/mcp` returns HTTP `401` with `WWW-Authenticate` pointing at resource metadata.

| Situation | Code | Agent should |
| --- | --- | --- |
| No / expired token | JSON-RPC `-32001` `UNAUTHENTICATED` | Restart OAuth (`/api/mcp/oauth/authorize`) |
| Missing scope | `-32003` `FORBIDDEN_SCOPE` | Re-auth and request the named scope |
| Integration not connected | `-32003` or connect-prompt data (`MCP_NOT_CONNECTED`) | Tell the user to connect it in Collabute Settings |
| PostHog reconnect / project missing | `MCP_RECONNECT_REQUIRED` / `MCP_PROJECT_REQUIRED` | Prompt reconnect or project pick |
| Not found | `-32004` | Narrow the query |
| Upstream timeout | `-32020` | Retry later |
| Rate limit | HTTP `429` | Honor `Retry-After` (MCP: 120 req / 60s per token) |

Public discovery (`/api/status`, `/api/agent/capabilities`) advertises 60 requests/minute and IETF `RateLimit` headers.

## Connect (any MCP client)

```text
https://api.collabute.ai/api/mcp
```

OAuth only. Do not send PATs or static `Authorization` headers.
