# Everyday-task pitch

Paste this into Muse step 1: *Describe your product*.

## One line

Collabute is the workspace layer Muse uses to recall team decisions, pull meeting action items, and look up Linear, Slack, GitHub, and Vercel without leaving the conversation.

## What the connector does

Collabute captures meetings, transcripts, and decisions, then connects the tools product teams already use. A Muse user who connects Collabute can ask about last week’s standup, turn a decision into a proposed Linear or Jira task, and check what shipped — using one OAuth grant instead of wiring each tool themselves.

Muse already has first-party Gmail, Calendar, and Outlook connectors. Collabute is not a replacement for those. Lead with meetings, memory, and connected work. Calendar, Gmail, and Notion are optional scopes for users who want one workspace view.

Default consent is read-heavy. Writes go through proposal tools (`write:propose`) except explicit calendar/Notion edits and meeting delete, which stay off the default grant.

## How users will use it

1. Open Muse Settings and connect Collabute.
2. Sign in with their Collabute account and approve scopes.
3. Ask Muse about meetings, decisions, tasks, or deploys.
4. Approve any proposed write (create a task from a meeting) in Collabute.

## Golden utterances

| # | User says | Tools | Scope |
| --- | --- | --- | --- |
| 1 | What did we decide about pricing last week? | `meeting.list_recent` → `meeting.get` → `memory.search` | `meeting:read`, `memory:read` |
| 2 | Pull action items from yesterday’s standup and propose Linear tasks. | `meeting.list_recent` → `meeting.get` → `meeting.propose_task_from_meeting` | `meeting:read`, `write:propose` |
| 3 | What’s blocked in Jira for onboarding? | `jira.search_tasks` | `jira:read` |
| 4 | Show open Linear issues assigned to me. | `linear.list_issues` (the user's Linear connector) | `linear:read` |
| 5 | Find the Slack thread about the launch. | `slack.search_threads` | `slack:read` |
| 6 | What’s deploying on Vercel right now? | `vercel.list_projects` → `vercel.list_deployments` | `vercel:read` |
| 7 | Open the GitHub PR for the checkout bug. | `github.search_pull_requests` → `github.get_pull_request` | `github:read` |
| 8 | What did PostHog say about signup conversion this week? | `posthog.ask_analytics` or `posthog.web_analytics_digest` | `posthog:read` |
| 9 | Find the Notion page for the launch brief. | `notion.search` → `notion.get_page` | `notion:read` |
| 10 | Show me the full transcript from the pricing meeting. | `meeting.list_recent` → `meeting.get_transcript` | `meeting:read` |
| 11 | What’s on the team calendar tomorrow? | `calendar.list_events` | `calendar:read` |
| 12 | Draft a follow-up from our last customer call and propose it as a task. | `meeting.get` → `meeting.propose_task_from_meeting` | `meeting:read`, `write:propose` |

Expected propose-write result: a pending approval in Collabute, not a silent mutation.

## What we are not claiming

- Muse should not send email or calendar invites through Collabute by default.
- Collabute does not replace Muse’s native Gmail or Calendar connectors.
- Custom (unreviewed) connectors are a fallback only. This packet is for the reviewed directory listing.
