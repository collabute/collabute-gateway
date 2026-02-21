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
Recommended v1:
- Personal access token (PAT) per user + org scope.
- Token revocation and expiry support.
- Role-based checks using existing permission service.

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
