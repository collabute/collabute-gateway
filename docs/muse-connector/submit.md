# Submit at muse.ai/platform

## Status (20 Sep 2026)

1. Opened https://muse.ai/platform → **Submit a connector**.
2. Signed in with work email `team@collabute.com`.
3. Meta emailed a 6-digit code. Code accepted.
4. **Stopped** on “What’s your birthday?” — confirming creates a **Meta Account** and accepts Meta terms. Do not invent a date. A company officer should enter their own birthday and finish the form.

Paste the answers below after that step. Record any extra fields Meta adds (SOC2, redirect, fee).

## Questions to ask Meta in the form (or a comment box)

- Who writes the connector — Meta from our API, or do we ship code?
- Is Streamable HTTP MCP accepted, or do you require REST?
- Review timeline, developer terms, listing fee / revenue share.
- Conflict with Muse first-party Gmail / Calendar connectors?

## Field answers

**Company / product**

- Name: Collabute
- Website: https://collabute.ai
- Contact: team@collabute.com
- Legal address: 8th Green, STE R, Dover, DE 19901, United States

**What the connector does**

Collabute is the workspace layer Muse uses to recall team decisions, pull meeting action items, and look up Linear, Slack, GitHub, and Vercel without leaving the conversation.

Collabute captures meetings, transcripts, and decisions, then connects the tools product teams already use. A Muse user who connects Collabute can ask about last week’s standup, turn a decision into a proposed Linear or Jira task, and check what shipped — using one OAuth grant.

Muse already has first-party Gmail, Calendar, and Outlook. Collabute is not a replacement for those. Lead with meetings, memory, and connected work. Default consent is read-heavy. Writes go through proposal tools until the user approves them in Collabute.

**How users will use it**

1. Open Muse Settings and connect Collabute.
2. Sign in with their Collabute account and approve scopes.
3. Ask Muse about meetings, decisions, tasks, or deploys.
4. Approve any proposed write in Collabute.

**API / MCP**

- MCP: https://api.collabute.ai/api/mcp
- Transport: Streamable HTTP, OAuth 2.1 + PKCE
- Docs: https://docs.collabute.ai/developers
- One-pager: this repo `docs/muse-connector/mcp-one-pager.md`
- OpenAPI (discovery): https://collabute.ai/openapi.json
- Redirect URIs: any `https:` callback Meta registers

**Legal**

- Privacy: https://collabute.ai/privacy-policy
- Terms: https://collabute.ai/terms-and-conditions
- DPA: not on a public URL; available for enterprise / Meta review
- Security: `docs/muse-connector/security.md`
- Vulnerability reports: private mail / GitHub admin, not public issues

**Payments**

- No Stripe Link in v1. Users subscribe at https://collabute.ai/pricing.

**Reviewer tenant**

- Org: Muse Reviewer (`muse-reviewer`)
- Seed: `REVIEWER_EMAIL=… pnpm run muse:seed-reviewer`
- Details: `docs/muse-connector/reviewer-tenant.md`

**Directory copy**

See [directory-assets.md](./directory-assets.md).
