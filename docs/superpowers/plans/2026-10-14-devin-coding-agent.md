# Devin as a third cloud coding agent

Status (2026-10-14): implemented across all five repos, uncommitted. Waiting on a real-key smoke test (Phase 5, step 2).

Add Devin next to Cursor and Tembo. Orgs bring their own Devin key, then Implement can launch a Devin session that opens the PR, takes follow-ups, and closes the loop like the other two.

Repos touched: collabute-gateway, collabute-meeting-service, collabute-task-management-service, collabute-landing (dashboard), collabute-desktop, plus docs.

## Devin API v3 (what we call)

Base `https://api.devin.ai`, `Authorization: Bearer <key>`. Spec: `https://docs.devin.ai/v3-openapi.yaml`.

| Our op | Devin call | Notes |
|---|---|---|
| validate key | `GET /v3/self` | Service user → `org_id`, `service_user_name`. PAT → `org_id` / `devin_sessions_org_id`, `user_name`. No org → reject (enterprise-only key). |
| launch | `POST /v3/organizations/{org_id}/sessions` | `prompt`, `repos: ["owner/name"]`, `tags: ["collabute"]`, `title`. Returns `session_id`, `url`. No base-branch field: put it in the prompt. |
| followUp | `POST /v3/organizations/{org_id}/sessions/{devin_id}/messages` | `{ message }`. Wakes a suspended session. 404 / archived → relaunch on the PR, like Cursor's gone-agent path. |
| getStatus | `GET /v3/organizations/{org_id}/sessions/{devin_id}` | `status`, `status_detail`, `pull_requests[{pr_url, pr_state}]`, `structured_output`. |
| summary | `GET .../sessions/{devin_id}/messages` | Last `source: "devin"` message. Fetch only once the run looks finished. |
| cancel | `DELETE .../sessions/{devin_id}` | `archive=false`. 404/409 → `false`. |
| repo preflight (best effort) | `GET /v3beta1/organizations/{org_id}/repositories` | Match `repo_path`. Beta: if the call itself fails, skip the check and let launch fail. |

Permissions the key needs: `UseDevinSessions` to create; `ManageOrgSessions` to message and terminate. Devin's Teams quick start says the built-in Member role "can create and manage Devin sessions", so setup copy recommends Member.

### Status mapping (`mapDevinStatus`)

| Devin | Ours |
|---|---|
| `new`, `claimed` | `queued` |
| `resuming`; `running` + `working` / `waiting_for_approval` / null | `running` |
| `running` + `waiting_for_user` | `awaiting_pr` if a PR exists, else `running` |
| `running` + `finished`; `exit` | `awaiting_pr` |
| `suspended` + `inactivity` / `user_request` | `awaiting_pr` |
| `suspended` + any quota, credit, payment, limit, or contract detail | `failed`, with "Devin stopped: out of credits" style message |
| `error`; `suspended` + `error` | `failed` |

`awaiting_pr` hands off to the existing close loop: PR present → `in_review`; no PR after 15 min → `failed` with the agent summary.

## Design decisions

1. **Devin org id: resolve, don't store.** The adapter calls `/v3/self` and caches `org_id` in memory keyed by a SHA-256 of the key (TTL ~1h). No migration, no change to the `apiKey: string` adapter interface, and key rotation just works. Alternative if we want it durable: a `metadata jsonb` column on `coding_agent_connections` plus passing the connection into adapters. Not needed for v1.
2. **No Collabute MCP for Devin in v1** (same as Tembo). Devin takes MCP servers at the org level, not per session. v2 option: setup docs for adding Collabute as a custom HTTP MCP server in Devin with a long-lived agent token. Fix the existing bug where `context-packager.ts:285-289` tells every provider "Collabute MCP is available" even when no token is attached.
3. **Kill every "not cursor ⇒ tembo" fallback.** Replace each two-way ternary with a `Record<CodingAgentProvider, …>` or an exhaustive `switch` so the compiler finds the next provider for us.
4. Out of scope for v1: `create_as_user_id` (needs Collabute → Devin user mapping), per-org `max_acu_limit` and `devin_mode` settings, Devin playbooks/knowledge. All are additive later.

## Phase 1 — Gateway

Schema and types
- `src/database/schema/coding-agent-connections.ts:6` add `'devin'` (column is `text`; no migration). Update `implementation-schema.spec.ts:39`.
- `src/integrations/coding-agents/coding-agents.types.ts` add `DEVIN_API_BASE`.

Adapter
- New `src/implementation/adapters/devin.adapter.ts` implementing `CodingAgentAdapter`, exporting `mapDevinStatus`. Uses `parseJsonResponse` / `toCodingAgentApiError('Devin', …)`; Devin errors are RFC 9457 `{ detail }`, so extend `toCodingAgentApiError` to read `detail`.
- Prompt: `buildLaunchPrompt(input, ['Base your work on branch <baseBranch> and open the pull request against it.'])`; follow-up adds "Stay on the existing pull request."
- `adapter.registry.ts:9-17` exhaustive switch; `implementation.module.ts` register `DevinAdapter`.
- New `devin.adapter.spec.ts` following `tembo.adapter.spec.ts` (mock `global.fetch`, `jsonResponse` helper): launch body, org-id caching, follow-up, gone-session relaunch, status table, PR pick, summary fetch, cancel 404 → false, repo-access error.

Key validation
- `coding-agents.service.ts:144-158` switch; add `validateDevin` (GET `/v3/self`, displayName `Devin (<service_user_name|user_name>)`, reject when no org id). Fix `defaultDisplayName` `:216-218`.

Hard-coded provider lists to update
- `implementation-launch.service.ts:288-289` `parseLaunchPayload` (currently throws for unknown providers).
- `implementation.service.ts:527` `toPendingProposalDto` (currently returns null) and the "Connect Cursor or Tembo" text at `:454`.
- `implementation-preflight.service.ts:41` text; `:75-80` stored-key check is Cursor-only (extend to Devin: cheap `/v3/self`).
- `implementation.controller.ts:220-223` `assertCanImplement`.
- `coding-agent-key-health.ts:6-8` `codingAgentLabel`.
- `mcp-registry.service.ts:1164, 1677-1690` (JSON schema `enum` at `:1686`), `:2511-2516`, `:3885-3916`.
- `agent-proposals.controller.ts:115-129`.
- Permissions: `permissions.constants.ts:184-185, 220-221` add `IntegrationType.DEVIN`; `permissions.service.ts:302-304` `isRestrictedCodingAgent` (otherwise members get allow-all).
- Specs: `permissions.service.spec.ts`, `implementation-preflight.service.spec.ts`, `implementation.service.spec.ts`, `implementation-launch.service.spec.ts`.

Docs
- `docs/coding-agent-onboarding.md` add a Devin section (service user, role, `cog_` key); `docs/ENV_VARS_REQUIRED.md:95`.

## Phase 2 — AI services (meeting + task)

collabute-meeting-service
- `src/chat/chat.service.ts:3849` tool enum, `:6991` provider check, `:10486-10488` system prompt ("Cursor or Tembo" → "the connected coding agent").
- `src/chat/pending-action.types.ts:88` `suggestedProvider`.
- `src/common/clients/mcp-tool-bridge.client.ts:353-355` description.
- Evals/specs that name providers: `chat.routing.spec.ts:2112-2281`, `evals/cases/routing.eval.ts:193-213`.

collabute-task-management-service
- `src/task-ai/task-ai.service.ts:818` enum, `:1288` check; spec `task-ai.service.spec.ts:621-706`.

## Phase 3 — Web dashboard (collabute-landing)

- `features/dashboard/implementations/implementation-state.ts:15, 86, 307`.
- `features/dashboard/implementations/coding-agent-status.ts:9, 17-24` (brand: label, logo, description).
- `features/dashboard/implementations/coding-agent-setup.tsx:24-35` (key/access URLs, steps, requirement).
- `features/dashboard/implementations/implementation-progress.ts:129-139` error hints.
- `features/dashboard/integrations/coding-agent-dialogs.tsx:31-33` placeholder (`cog_…`).
- `features/dashboard/integrations/coding-agent-tiles.tsx`, `repository-defaults.tsx:212, 273, 843`.
- `features/dashboard/assistant/agent-implementation-card.tsx:225-255` (hard-coded status fetches), `:917` copy.
- Logo in `public/`. E2E: `implementation-experience.spec.ts`, `integrations-agents-defaults.spec.ts`, `agent-chat-parity.spec.ts`; unit `implementation-state.test.ts`.

## Phase 4 — Desktop

Shared
- `src/shared/types/index.ts:3054` union; export a `CODING_AGENT_PROVIDERS` array and drive the UI from it.
- `src/shared/lib/implementation.ts:61-65, 140-142` (label fallback is "Cursor"), `:145-173` `CODING_AGENT_SETUP.devin` (key URL `app.devin.ai/settings` service users, access URL for Devin's GitHub integration), `:318-375` failure hints ("devin does not have access", "no devin connection", out-of-credits), `:422, 843` copy.
- `src/shared/lib/repo-binding.ts:114` copy (also route through `tShared`).

Renderer
- `use-coding-agent-queries.ts:62-86` refactor `useCodingAgentConnections` to a provider-keyed map instead of adding `devinStatus`/`connectDevin`/… fields.
- `use-coding-agent-access.ts:47-88` → `canUse: Record<provider, boolean>`; test.
- `use-implementation-panel.ts:104-110, 192-210, 371-439, 890-895` iterate providers (default order Cursor, Tembo, Devin).
- `confirm-strip.tsx:76, 92, 116-118`; `implementation-preview.tsx:91`; `chat/components/types.ts:524` use the shared type.
- `integrations-settings.tsx` tile list `:1758-1795`, tile status `:1491-1536`, handlers `:1040-1076`, optimistic state `:491-506, 683-698`, manage dialog `:2383-2490` (replace `isCursor` boolean with per-provider copy), unions `:153, 255, 265, 270`.
- `repository-defaults.tsx:67-71, 138-153, 317, 541-547`.
- `coding-agent-connect-dialog.tsx:22-47` `PROVIDER_COPY.devin` (placeholder `cog_…`).
- `meeting-trail-presenter.ts:77-80, 196` label + logo; `integration-logos.ts:19` add `devin` (and the missing `cursor`).
- Logo `public/devin-logo.png`, square ≥256px with its own background.

i18n
- New strings in `shared-translations.ts` and `settings-part-integrations.ts` with fa and ar; generalize the "Cursor or Tembo" strings (`shared-translations.ts:86`, `settings-part-integrations.ts:250`, `settings-part-tools.ts:32`, `home-workspace.ts:333`). `bun run i18n:check`.

Tests: `bun test src/shared/lib/implementation.test.ts src/shared/lib/repo-binding.test.ts` and the two hook/presenter tests; `bun run typecheck`, `bun run lint`.

## Phase 5 — Verify and ship

1. Unit: gateway `devin.adapter.spec.ts` and the touched specs, run one file at a time with `--runInBand` (no full Jest runs).
2. Real-key smoke test against Devin: connect, launch on a sandbox repo, follow-up, cancel. Confirm the open questions below.
3. E2E on develop: deploy gateway + AI services to develop, run desktop with `bun run dev:develop`, connect Devin, Implement from a task, watch queued → running → in_review, request changes from a GitHub review comment, cancel a second run.
4. Release order: gateway → meeting/task services → landing → desktop. Old desktop builds drop runs with unknown providers (`parseImplementationRun` returns null) but can't connect Devin, so the risk is limited to orgs that connect Devin on the web and still use an old desktop build.
5. Release PR via `.cursor/skills/create-pr/SKILL.md`; optional feature intro.

## To verify with a real key

- `repos` format: the adapter sends Devin's own `repo_path` from the repository list, falling back to `owner/name`; confirm the fallback works.
- What a session looks like after it opens a PR: `finished`, or `waiting_for_user`?
- `/v3/self` shape for PATs (`org_id` vs `devin_sessions_org_id`).
- Rate limits under 30 s polling across many runs.
