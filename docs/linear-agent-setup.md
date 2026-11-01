# Linear Agent Setup & Testing Guide

> **Retired.** The gateway no longer handles Linear Agent sessions: the
> `/api/linear/agent/webhook` endpoint, `LinearAgentService` and
> `LinearAgentActivityService` are gone, because meeting-service's
> `/api/chat/agent-stream` no longer accepts `linearContext`. Linear issue work
> goes through Flow and the user's Linear MCP connector. The agent OAuth
> install, status and disconnect endpoints are still in place until the task
> service is retired. The rest of this guide is kept for history only.

This document covers how to configure your Linear OAuth application for agent support, install the agent, and test the integration.

## Prerequisites

- Linear workspace admin access
- Collabute services running:
  - `collabute-gateway` (handles OAuth & webhooks)
  - `collabute-task-management-service` (Linear API operations)
  - `collabute-meeting-service` (AI processing)
- Environment variables configured (see below)

---

## Step 1: Configure Linear OAuth Application

### 1.1 Access Linear Settings

1. Go to [Linear Settings](https://linear.app/settings) → **API** → **OAuth applications**
2. Select your existing Collabute OAuth application (or create one if it doesn't exist)

### 1.2 Enable Agent Capabilities

In your OAuth application settings, ensure the following:

| Setting | Value |
|---------|-------|
| **Application name** | Collabute |
| **Redirect URIs** | Add: `https://your-gateway-url/api/linear/agent/oauth/callback` |
| **Webhook URL** | `https://your-gateway-url/api/linear/agent/webhook` |
| **Agent enabled** | ✅ Enabled |

> **Important**: You need TWO redirect URIs:
> - User integration: `https://your-gateway-url/api/linear/oauth/callback`
> - Agent installation: `https://your-gateway-url/api/linear/agent/oauth/callback`

### 1.3 Configure Agent Settings 

In the **Agent** section of your OAuth app:

1. **Agent name**: `Collabute`
2. **Agent description**: `Provides meeting context, creates sub-issues, and answers questions about past meetings.`
3. **Agent instructions** (system prompt for Linear):
   ```
   You are Collabute, an AI assistant that helps with meeting-related tasks in Linear.
   You can:
   - Find relevant meeting context for issues
   - Create sub-issues based on meeting action items
   - Answer questions about past meetings and discussions
   - Update issue status and add comments
   
   When asked about meetings, search for relevant meeting summaries and transcripts.
   ```

4. **Capabilities**:
   - ✅ Assignable (can be assigned to issues)
   - ✅ Mentionable (can be @mentioned in comments)

### 1.4 Note Your Credentials

You'll need:
- **Client ID** → `LINEAR_CLIENT_ID`
- **Client Secret** → `LINEAR_CLIENT_SECRET`

---

## Step 2: Environment Variables

Add these to your `.env` files:

### collabute-gateway/.env

```bash
# Linear OAuth (shared between user integration and agent)
LINEAR_CLIENT_ID=your_client_id
LINEAR_CLIENT_SECRET=your_client_secret

# App URL (for OAuth redirects)
APP_URL=https://your-gateway-url

# Frontend URL (for post-OAuth redirects)
FRONTEND_URL=https://your-frontend-url

# Internal service key (for webhook signature verification fallback)
INTERNAL_SERVICE_KEY=your-secure-internal-key
```

### collabute-task-management-service/.env

```bash
# Same Linear credentials
LINEAR_CLIENT_ID=your_client_id
LINEAR_CLIENT_SECRET=your_client_secret
```

### collabute-meeting-service/.env

```bash
# Task service URL for internal API calls
TASK_SERVICE_URL=http://localhost:3002
# or in production: http://collabute-task-management-service:3002

# Internal service key (must match gateway)
INTERNAL_SERVICE_KEY=your-secure-internal-key
```

---

## Step 3: Database Migration

Run migrations to create the agent tables:

```bash
# In collabute-task-management-service
cd /path/to/collabute-task-management-service
pnpm run db:generate  # Generate migration files if not already done
pnpm run db:migrate   # Apply migrations

# In collabute-gateway (if using separate DB)
cd /path/to/collabute-gateway
pnpm run db:generate
pnpm run db:migrate
```

The migrations create:
- `linear_agent_installations` - Stores agent installation tokens per organization
- `linear_agent_sessions` - Tracks individual agent conversation sessions

---

## Step 4: Install the Agent

### 4.1 Via API (Recommended for Testing)

```bash
# Get the OAuth install URL
curl -X GET "https://your-gateway-url/api/linear/agent/oauth/url" \
  -H "Authorization: Bearer YOUR_JWT_TOKEN"

# Response:
# { "url": "https://linear.app/oauth/authorize?..." }
```

Open the returned URL in a browser to complete the OAuth flow.

### 4.2 Via Frontend

Add an "Install Linear Agent" button that calls:

```typescript
const response = await fetch('/api/linear/agent/oauth/url', {
  headers: { 'Authorization': `Bearer ${token}` }
});
const { url } = await response.json();
window.location.href = url;
```

### 4.3 Check Installation Status

```bash
curl -X GET "https://your-gateway-url/api/linear/agent/status" \
  -H "Authorization: Bearer YOUR_JWT_TOKEN"

# Response:
# { "installed": true, "linearOrganizationName": "Your Org", "isActive": true }
```

---

## Step 5: Test the Agent

### 5.1 Assign Agent to an Issue

1. Open any issue in Linear
2. In the **Assignee** field, select **Collabute** (your agent)
3. The agent will receive an `AgentSessionEvent` webhook

### 5.2 Mention Agent in a Comment

1. Open any issue in Linear
2. Add a comment: `@Collabute what meetings discussed this feature?`
3. The agent will receive an `AgentSessionEvent` webhook and respond

### 5.3 Monitor Webhook Events

Check the gateway logs for incoming webhooks:

```bash
# If running locally
tail -f logs/gateway.log | grep "linear-agent"

# Or check the terminal output
# Look for: "Received Linear agent webhook"
```

### 5.4 Verify Agent Response

After triggering the agent, check:

1. **Linear Issue**: The agent should add a comment or update the issue
2. **Gateway Logs**: Look for activity emission logs
3. **Database**: Check `linear_agent_sessions` table for session records

```sql
-- Check recent sessions
SELECT * FROM linear_agent_sessions 
ORDER BY created_at DESC 
LIMIT 10;
```

---

## Step 6: Testing Checklist

### Webhook Flow
- [ ] Assign agent to issue → webhook received
- [ ] Mention agent in comment → webhook received
- [ ] Webhook signature validates correctly
- [ ] Session stored in database

### AI Processing
- [ ] Agent emits "thinking" activity
- [ ] Meeting context retrieved correctly
- [ ] Response generated and sent back to Linear

### Agent Actions
- [ ] Create sub-issue works
- [ ] Update issue state works
- [ ] Add comment works
- [ ] Find related meetings works

### Error Handling
- [ ] Invalid webhook signature rejected
- [ ] Missing installation handled gracefully
- [ ] AI errors reported back to Linear

---

## Troubleshooting

### Agent not receiving webhooks

1. Verify webhook URL is correct in Linear OAuth settings
2. Check gateway is accessible from the internet (not localhost)
3. Verify the webhook endpoint is in `publicRoutes` in `routes.json`

### "Installation not found" error

1. Re-run the OAuth installation flow
2. Check `linear_agent_installations` table for the organization
3. Verify `LINEAR_CLIENT_ID` matches the OAuth app

### Webhook signature validation fails

1. The webhook secret is stored per-installation from the OAuth response
2. Check `webhook_secret` column in `linear_agent_installations`
3. Fallback uses `INTERNAL_SERVICE_KEY` for HMAC

### Agent not responding in Linear

1. Check gateway logs for errors
2. Verify `meeting-service` is running and accessible
3. Check `TASK_SERVICE_URL` is correct in meeting-service
4. Verify AI API keys are configured

---

## API Reference

### Endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/linear/agent/oauth/install` | Redirect to Linear OAuth (browser) |
| GET | `/api/linear/agent/oauth/url` | Get OAuth URL as JSON |
| GET | `/api/linear/agent/oauth/callback` | OAuth callback (public) |
| GET | `/api/linear/agent/status` | Check installation status |
| POST | `/api/linear/agent/disconnect` | Disconnect agent |

### Webhook Payload

Linear sends `AgentSessionEvent` webhooks:

```json
{
  "type": "AgentSession",
  "action": "create",
  "organizationId": "org_xxx",
  "data": {
    "id": "session_xxx",
    "status": "PENDING",
    "issue": {
      "id": "issue_xxx",
      "identifier": "PROJ-123",
      "title": "Issue title"
    },
    "actor": {
      "id": "user_xxx",
      "name": "User Name"
    },
    "trigger": "assignment",
    "content": "User message if mentioned"
  }
}
```

### Agent Activities

The agent can emit these activity types:

| Type | Purpose |
|------|---------|
| `thought` | Show reasoning (ephemeral, disappears) |
| `action` | Show action being taken |
| `response` | Final response to user |
| `error` | Error message |
| `elicitation` | Ask user for more info (with options) |

---

## Architecture Overview

```
┌─────────────────┐     ┌──────────────────────┐     ┌─────────────────────┐
│     Linear      │────▶│   collabute-gateway  │────▶│  meeting-service    │
│  (Webhook POST) │     │  /api/linear/agent/  │     │  /api/chat/agent-   │
│                 │     │       webhook        │     │       stream        │
└─────────────────┘     └──────────────────────┘     └─────────────────────┘
                                   │                           │
                                   │                           │
                                   ▼                           ▼
                        ┌──────────────────────┐     ┌─────────────────────┐
                        │  PostgreSQL (agent   │     │  task-management-   │
                        │  installations &     │     │     service         │
                        │     sessions)        │     │  (Linear API ops)   │
                        └──────────────────────┘     └─────────────────────┘
```

---

## Next Steps

1. **Add Frontend UI**: Build settings page for agent installation/disconnection
2. **Add More Tools**: Extend AI tools for more Linear operations
3. **Add Analytics**: Track agent usage and response quality
4. **Add Rate Limiting**: Prevent abuse of agent endpoints
