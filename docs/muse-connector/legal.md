# Legal and privacy answers (full MCP)

Meta will review third-party data that can leave Slack, GitHub, Notion, Gmail, and similar providers through Collabute into Muse. Attach these links and keep the default consent read-heavy ([mcp-one-pager.md](./mcp-one-pager.md)).

## Public legal

| Document | URL | Status |
| --- | --- | --- |
| Privacy policy | https://collabute.ai/privacy-policy | Live |
| Terms | https://collabute.ai/terms-and-conditions | Live |
| Support / contact | https://collabute.ai/support | Live — team@collabute.com |
| DPA | — | Not published at a stable URL. Offer under NDA / enterprise if Meta asks. |

Legal entity address (from support page): 8th Green, STE R, Dover, DE 19901, United States. HQ listed as San Francisco, CA.

## What Muse can read (per scope)

| Scope | Data Muse can retrieve |
| --- | --- |
| `memory:read` | Org memory snippets, decisions, and context bundles the user can already see |
| `meeting:read` | Meetings the user created, participates in, or is shared — titles, summaries, cited snippets, paginated transcripts |
| `meeting:write` | Permanent delete of a meeting the user can access (off default grant) |
| `linear:read` / `jira:read` | Tasks/issues already indexed or connected for that org |
| `slack:read` | Indexed threads and Collabute suggestions |
| `calendar:read` | Events from the user’s connected Google or Microsoft calendar |
| `calendar:write` | Create/update events (off default grant) |
| `gmail:read` | Profile, labels, message/thread search and bodies, attachments |
| `vercel:read` | Projects and deployments for the connected Vercel account |
| `github:read` | Repos, issues, PRs, file contents, workflow runs the GitHub App can see |
| `posthog:read` | Projects, dashboards, insights, errors, web/LLM analytics the user authorized |
| `notion:read` | Pages and data sources the Notion connection can see |
| `notion:write` | Create/append/update Notion pages (off default grant) |
| `write:propose` | Pending proposals only — no silent third-party mutation |

Meeting visibility is not “any org member.” MCP uses the same access rule as retrieval: creator, participant/email match, internal share, or org auto-share settings.

## Secrets and credentials

- Linear, Slack, GitHub, Notion, Google, Microsoft, Vercel, and PostHog tokens stay in Collabute.
- MCP clients receive normalized tool results, never provider refresh tokens or API keys.
- Tool payloads redact keys matching `token|secret|password|authorization|cookie|api_key|refresh`.
- MCP personal access tokens are disabled. OAuth is the only MCP auth.

## Consent

1. User starts Muse → Collabute OAuth.
2. User signs in to Collabute (WorkOS).
3. Consent page lists requested scopes for the active organization.
4. Approve issues an access token (15 min) and refresh token (30 days), hashed at rest, bound to that user + org.
5. User can disconnect the Muse client (revoke grant) or disconnect a provider in Settings → Integrations.

Downstream provider terms still apply. Connecting Collabute does not expand a user’s Slack/GitHub/Gmail rights beyond what that provider already granted Collabute.

## Retention and audit

- Every MCP `tools/call` writes `mcp_audit_logs` (request id, user, org, tool, redacted args, status, latency).
- Audit retention: 90–730 days, default 365 (`MCP_AUDIT_RETENTION_DAYS`).
- Meeting/transcript retention follows Collabute product policy in the privacy policy.
- Users delete a meeting via product UI or `meeting.delete` when that scope is granted.

## Recommended listing posture

List the full tool catalog in the packet. For the first directory listing, ask Meta to present the default read-heavy + `write:propose` consent. Call out that Muse already ships Gmail/Calendar, so those Collabute scopes are optional, not the listing reason.

## Questions to ask Meta on the form

- Who writes the adapter — Meta from our MCP, or do we ship code?
- Is Streamable HTTP MCP accepted, or do you require REST?
- Review timeline, developer terms, fee / revenue share.
- Any conflict with Muse’s first-party Gmail/Calendar connectors?
