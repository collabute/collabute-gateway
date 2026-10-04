# Security one-pager

Answers for Meta’s functional/security review. These are existing controls, not new work.

## Auth

- MCP is OAuth-only. Personal access tokens are rejected on `/api/mcp`.
- Authorization code + PKCE (`S256`). Public clients (`token_endpoint_auth_method=none`).
- Device authorization grant for headless clients.
- Access tokens: opaque `clbt_mcp_at_*`, HMAC-SHA256 hashed at rest, default TTL 900s.
- Refresh tokens: hashed at rest, default TTL 30 days, rotated on refresh.
- Every token is bound to exactly one `userId` and one `organizationId`.
- Resource indicators (RFC 8707) must match `https://api.collabute.ai/api/mcp` when supplied.
- Redirect URIs: `https:` only (plus localhost HTTP and native app schemes). `javascript:`, `data:`, and `file:` are rejected.

## Isolation and authorization

- Org boundary is checked on every tool call.
- Meeting tools use `buildMeetingAccessCondition` (creator, participant, share, or org auto-share) — membership alone is not enough.
- Role and integration-connection checks run per tool. Missing provider → connect prompt, not a raw 500.
- Scopes gate `tools/list` and `tools/call`. Missing scope → `-32003` with the required scope name.

## Data protection

- Provider credentials never returned to MCP clients.
- Tool results run through `redactSensitive` (keys matching token/secret/password/authorization/cookie/api_key/refresh).
- Writes default to proposal tools. High-impact mutations require user approval in Collabute.
- `meeting.delete` is explicit, scoped, and off the default Muse grant.

## Abuse controls

- In-process MCP rate limit: 120 requests / 60s per token. HTTP `429` + retry hint.
- Public site endpoints advertise IETF `RateLimit` headers (60/min on discovery).
- Audit log per method/tool: request id, user, org, client, redacted args, status, latency, result size.
- Oversized tool results are rejected.

## Vulnerability reporting

Report privately to repository administrators. Do not file a public GitHub issue with exploit details or credentials.

Policy: [.github/SECURITY.md](../../.github/SECURITY.md)

Include component, reproduction, impact, and evidence that can be shared safely. Maintainers acknowledge, assess severity, remediate, rotate secrets if needed, and keep an incident record.

## What we will not do for this review

- No PAT export for Muse.
- No Stripe Link / in-agent checkout in v1.
- No new Muse-specific runtime until Meta says they will not wire MCP themselves.
