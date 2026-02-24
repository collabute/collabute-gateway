# Collabute MCP Overview (Non-Technical)

## What This Is
Collabute MCP is a shared bridge that lets AI assistants (like Codex, Cursor, and Claude) safely use your organization's context and integrations through one trusted connection.

Instead of each AI tool connecting directly to Slack, Linear, Vercel, and meeting memory in different ways, they all use the same Collabute MCP.

## Why It Matters
- Consistency: Every AI assistant sees the same organizational truth.
- Security: Access is controlled by Collabute roles and permissions.
- Secure sign-in: OAuth links each MCP client session directly to a real user + org.
- Reliability: Data is normalized into one format.
- Auditability: Activity can be logged and reviewed.
- Faster adoption: New AI tools can plug in without rebuilding integrations.

## Simple Mental Model
- The external AI assistant is the "speaker" that talks to the user.
- Collabute MCP is the "data and action layer" it consults.
- Integrations (Slack, Linear, Vercel) stay behind Collabute.

So:
User -> AI assistant -> Collabute MCP -> Collabute services -> integrations

## What MCP Does and Does Not Do
### MCP does
- Provide context from meetings and memory.
- Provide data from connected integrations.
- Enforce organization and role boundaries.
- Return structured results the AI can use.

### MCP does not
- Replace the AI assistant's model.
- Produce the final conversational answer by itself.
- Expose raw integration credentials to clients.

## Who Returns the Final Answer?
The connected AI assistant returns the final answer.

Collabute MCP returns tool results (facts, context, statuses, references, and action outcomes), which the AI assistant uses to craft the response.

## When AI Assistants Should Use Collabute MCP
Assistants should call MCP whenever a request depends on organization-specific context, for example:
- "What did we decide last week about pricing?"
- "Show open tasks from Linear related to onboarding."
- "What's the latest deployment status in Vercel?"
- "Draft a response based on our recent meeting decisions."

If the task is generic and does not need company context, MCP may not be needed.

## Safe Action Model
For initial rollout, MCP is typically:
- Read-heavy for context and status
- Controlled for changes (proposal and approval where needed)
- OAuth-only access for MCP endpoint usage (no manual PAT export required)

This helps avoid accidental or low-confidence writes from autonomous agents.

## What Success Looks Like
- Teams can use any supported AI assistant with the same Collabute knowledge.
- Answers are more accurate because they include real org context.
- Security and compliance remain centralized in Collabute.
- Integration behavior is predictable across all AI tools.

## Rollout Recommendation
1. Start with read-only and high-value lookup flows.
2. Add controlled action flows with approvals.
3. Expand integrations and automation after observability is stable.

## Executive Summary
Collabute MCP makes your AI ecosystem interoperable, secure, and consistent. It lets different assistants work with the same organizational memory and integrations without duplicating risk and complexity in each client.
