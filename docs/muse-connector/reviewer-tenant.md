# Meta e2e reviewer tenant

Meta will click through OAuth and run the golden utterances. Seed a dedicated org; do not use a customer workspace.

## What reviewers need

- Login: an existing Collabute user (WorkOS). The seed script does not create passwords.
- Org slug: `muse-reviewer`
- Three completed meetings with transcripts + summaries
- Participant row matching the reviewer email so MCP meeting access succeeds
- Known-good prompts from [pitch.md](./pitch.md)
- One propose-write that stays pending (`meeting.propose_task_from_meeting`)

Integrations (Linear, Slack, calendar, GitHub, …) require a human OAuth in Settings → Integrations. The seed cannot mint those tokens.

## Seed

Requires `DATABASE_URL` and a user that already exists:

```bash
REVIEWER_EMAIL=team@collabute.com pnpm run muse:seed-reviewer
```

Optional:

```bash
REVIEWER_EMAIL=team@collabute.com \
ORG_SLUG=muse-reviewer \
ORG_NAME="Muse Reviewer" \
pnpm run muse:seed-reviewer -- --dry-run
```

Use DEV or a dedicated review DB. Do not point this at production unless you intend to host Meta there.

The script is idempotent on `organization.slug` + meeting `external_id` values:

- `muse-reviewer-pricing`
- `muse-reviewer-standup`
- `muse-reviewer-launch`

## After seed (human)

1. Sign in as `REVIEWER_EMAIL` and set the active org to Muse Reviewer.
2. Connect at least Linear + Slack + one calendar if you claimed them on the form.
3. In Muse (or any MCP client) connect `https://api.collabute.ai/api/mcp`.
4. Run utterances 1, 2, 5, and 10 from [pitch.md](./pitch.md).
5. Confirm utterance 2 creates a **pending** proposal, not a live Linear issue.

## Prompts that must return data after seed (no integrations)

- “What did we decide about pricing last week?”
- “Show me the full transcript from the pricing meeting.”
- “Pull action items from yesterday’s standup and propose a task.”

`memory.search` may be thin until embeddings/indexers run. Prefer `meeting.list_recent` → `meeting.get` for the first e2e pass.

## Credentials to send Meta

Send over a private channel, not the public form if it is world-readable:

- Email of the seeded user
- Note: they sign in with WorkOS (Google / magic link), not a shared password
- Org name: Muse Reviewer
- MCP URL: https://api.collabute.ai/api/mcp
- This packet
