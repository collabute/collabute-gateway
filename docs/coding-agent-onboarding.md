# Coding Agent Onboarding

Internal checklist for Task → PR dispatch. Register the GitHub App on the gateway. Cursor, Tembo, and Devin have no partner OAuth for launching agents — customers paste API keys in Settings.

Cursor/Tembo/Devin hold clone + commit + PR. The Collabute GitHub App is metadata only (repos, PR status, comments). We do not merge. Customers pay Cursor, Tembo, and Devin; Collabute does not bill those vendors.

Only Cursor gets a Collabute MCP token per run (it accepts MCP servers per launch). Tembo and Devin don't, so their prompts don't mention Collabute MCP.

---

## GitHub App (`Collabute`)

Create at [GitHub → Settings → Developer settings → GitHub Apps](https://github.com/settings/apps/new). Org or selected-repo install.

### URLs

| Setting | Value |
|---------|-------|
| Callback URL | `${APP_URL}/api/github/oauth/callback` |
| Webhook URL | `${APP_URL}/api/github/webhook` |
| Setup URL | `${APP_URL}/api/github/oauth/callback` (required — GitHub stays on the install page if this is blank) |
| Redirect on update | On |

Local: `http://localhost:8080`. Production: the public gateway origin (e.g. `https://api.collabute.ai`).

### Permissions

| Permission | Access |
|------------|--------|
| Metadata | Read |
| Contents | Read |
| Pull requests | Read + write (comment only) |
| Issues | Read |
| Actions | Read |

Do **not** grant Contents write.

### Subscribe to events

- `pull_request`
- `issue_comment`

### Gateway env

Copy from the App’s settings into `collabute-gateway`:

```bash
GITHUB_APP_ID=123456
GITHUB_APP_CLIENT_ID=Iv1.your-github-app-client-id
GITHUB_APP_CLIENT_SECRET=your-github-app-client-secret
GITHUB_APP_PRIVATE_KEY="-----BEGIN RSA PRIVATE KEY-----\n...\n-----END RSA PRIVATE KEY-----"
GITHUB_APP_WEBHOOK_SECRET=your-github-app-webhook-secret
```

`GITHUB_APP_PRIVATE_KEY` accepts multiline PEM or a single `\n`-escaped line.

### Install checklist

- [ ] App created, named `Collabute`
- [ ] Permissions and events above
- [ ] Webhook URL is `${APP_URL}/api/github/webhook`
- [ ] Callback URL and Setup URL are `${APP_URL}/api/github/oauth/callback`
- [ ] Five `GITHUB_APP_*` vars set on gateway (local + DEV/PROD SSM config)
- [ ] Installed on the target org or selected repos
- [ ] Webhook deliveries reach the gateway (signature uses `GITHUB_APP_WEBHOOK_SECRET`)

---

## Cursor (BYO API key)

No Collabute OAuth app. No `CURSOR_*` gateway env.

Customer steps (Settings copy):

1. Create a [service account API key](https://cursor.com/docs/account/enterprise/service-accounts).
2. Link GitHub in Cursor (Cursor holds write access).
3. Paste the key in Collabute Settings → Integrations.

We validate with `GET https://api.cursor.com/v1/me` (or the current key-info equivalent). Stored keys are encrypted with `TokenEncryptionService` (`ENCRYPTION_KEY`), same as Linear agent tokens.

Usage is billed on the customer’s Cursor account.

---

## Tembo (BYO API key)

No Collabute OAuth app for launch. Tembo OAuth is inbound (they connect GitHub/Notion), not for Collabute-as-client. No `TEMBO_*` gateway env.

Customer steps (Settings copy):

1. Create an API key in the Tembo dashboard.
2. Install Tembo’s GitHub App on the target repos (Tembo holds write access).
3. Paste the key in Collabute Settings → Integrations.

We validate with a cheap list/session call. Same encryption as Cursor.

Usage is billed on the customer’s Tembo account.

---

## Devin (BYO API key)

No Collabute OAuth app. No `DEVIN_*` gateway env. Needs a Devin Teams or Enterprise plan (service users).

Customer steps (Settings copy):

1. In Devin, open Settings → Devin API → Service users and provision a service user with the **Member** role (it can create and manage sessions). Copy its `cog_` key; Devin shows it once.
2. Connect GitHub in Devin ([Settings → Connections → GitHub](https://app.devin.ai/settings/connections/github)) and include the target repos (Devin holds write access).
3. Paste the key in Collabute Settings → Integrations.

We validate with `GET https://api.devin.ai/v3/self` and reject keys with no org (enterprise-level keys can't create sessions). The adapter resolves the org id the same way at run time and caches it in memory per key hash, so nothing extra is stored. Same encryption as Cursor.

How runs map:

- Launch: `POST /v3/organizations/{org}/sessions` with the prompt, `repos`, `title`, and tag `collabute`. Devin has no base-branch field, so the branch goes in the prompt. Before launch we look the repo up in `GET /v3beta1/organizations/{org}/repositories` to fail early when Devin can't see it; if that beta endpoint errors we launch anyway.
- Follow-up: `POST …/sessions/{id}/messages`, which also wakes a suspended session. Archived or deleted sessions relaunch on the PR, like Cursor.
- Status: `running` + `finished` / `waiting_for_user` (with a PR), `exit`, and inactivity suspension all hand off to the close loop as `awaiting_pr`. Suspension for credits, quota, payment, or usage limits fails the run with a "Devin stopped: …" message.
- Cancel: `DELETE …/sessions/{id}?archive=false`.

Devin also answers review comments on PRs its sessions opened, on its own. Collabute's GitHub follow-ups go through a proposal first, so a team that uses both may see Devin react to a comment before the Collabute follow-up is approved.

Usage is billed on the customer's Devin account (ACUs).
