# Railway Deployment Guide

This guide explains how to deploy the Collabute API Gateway on Railway and configure it to proxy requests to your backend services.

## Architecture Overview

```
Internet
    │
    ▼
┌─────────────────────────────────────────────────────────┐
│  API Gateway (Public)                                   │
│  https://api.collabute.ai                              │
│  - Authentication (WorkOS)                              │
│  - Session validation                                   │
│  - Request routing                                      │
│  - User context injection (X-User-ID, X-Organization-ID)│
└─────────────────────────────────────────────────────────┘
    │
    ▼ (Railway Private Network)
┌─────────────────────────────────────────────────────────┐
│                                                         │
│  ┌─────────────────┐  ┌─────────────────┐              │
│  │ Meeting Service │  │ Task Service    │              │
│  │ :3001           │  │ :3004           │              │
│  │ /api/meetings/* │  │ /api/tasks/*    │              │
│  │ /api/audio/*    │  │ /api/linear/*   │              │
│  │ /ws/meetings/*  │  │                 │              │
│  └─────────────────┘  └─────────────────┘              │
│                                                         │
│  ┌─────────────────┐  ┌─────────────────┐              │
│  │ Communication   │  │ PostgreSQL      │              │
│  │ Service :3003   │  │ (Railway)       │              │
│  │ /api/slack/*    │  │                 │              │
│  │ /api/notif/*    │  │                 │              │
│  │ /ws/notif/*     │  │                 │              │
│  └─────────────────┘  └─────────────────┘              │
│                                                         │
└─────────────────────────────────────────────────────────┘
```

## Prerequisites

- Railway account with a project containing:
  - `collabute-meeting-service`
  - `collabute-task-service` (or `collabute-task-management-service`)
  - `collabute-communication-service`
  - PostgreSQL database
- WorkOS account with API keys configured

## Production Promotion Order

When promoting `develop` to production, **the gateway must deploy first**:

1. **collabute-gateway** — carries the notification-type enum migrations (`0063`/`0064`:
   `MEETING_STARTING_SOON`, `ACTION_ITEM_DETECTED`, `TASK_COMMENTED`, `TASK_DUE_SOON`,
   `TASK_OVERDUE`), the schema-derived inbox validator, and the restored
   `/api/inngest` proxy to meeting-service.
2. **collabute-meeting-service**, **collabute-task-service**, **collabute-communication-service**
   — in any order, once the gateway is live. These services already send the new
   notification types; against an older gateway every such notification is
   silently rejected with a 400 (the inbox client swallows failures with a warn log).
3. **collabute-desktop** — independent; ship whenever.

The gateway's own Inngest app serves at `/api/inngest-gateway` (NOT `/api/inngest`,
which is the proxy to meeting-service's registered Inngest Cloud serve URL). When
registering the gateway app in Inngest Cloud, use the `/api/inngest-gateway` path.

## Deployment Steps

### 1. Deploy the Gateway

```bash
# Link to your Railway project
railway link

# Deploy
railway up
```

Or connect your GitHub repository to Railway for automatic deployments.

### 2. Configure Public/Private Access

**Only the API Gateway should have a public domain.** Backend services should be private.

| Service       | Public Domain           | Private Network |
| ------------- | ----------------------- | --------------- |
| Gateway       | `api.collabute.ai`     | Yes             |
| Meeting       | None (remove if exists) | Yes             |
| Task          | None (remove if exists) | Yes             |
| Communication | None (remove if exists) | Yes             |
| PostgreSQL    | None                    | Yes             |

To remove public domains from backend services:

1. Go to Railway Dashboard → Service → Settings
2. Under "Public Networking", remove any generated domains

### 3. Find Internal Service Hostnames

Railway provides internal DNS names for service-to-service communication.

1. Go to Railway Dashboard → Your Service
2. Click **Settings** → **Networking**
3. Find the **Private Networking** section
4. Copy the internal hostname (e.g., `collabute-meeting-service.railway.internal`)

### 4. Set Environment Variables

Configure the gateway with these environment variables in Railway:

```env
# Application
NODE_ENV=production
PORT=8080

# Database (use Railway's reference variable)
DATABASE_URL=${{Postgres.DATABASE_URL}}

# WorkOS Authentication
WORKOS_API_KEY=sk_live_your_api_key
WORKOS_CLIENT_ID=client_your_client_id
WORKOS_COOKIE_PASSWORD=your_32_character_minimum_password
WORKOS_WEBHOOK_SECRET=whsec_your_workos_webhook_secret

# Backend Services (Railway Private Network)
MEETING_SERVICE_URL=http://collabute-meeting-service.railway.internal:3001
TASK_SERVICE_URL=http://collabute-task-service.railway.internal:3004
COMMUNICATION_SERVICE_URL=http://collabute-communication-service.railway.internal:3003

# Context Graph (AWS Memgraph Bolt)
GRAPH_DB_URI=bolt://<aws-prod-elastic-ip>:7687
GRAPH_DB_USERNAME=gateway
GRAPH_DB_PASSWORD=<from-ssm>

# Application URLs
FRONTEND_URL=https://app.collabute.com
APP_URL=https://api.collabute.ai

# Logging
LOG_LEVEL=info
```

> **Note:** Replace the service hostnames with your actual Railway internal DNS names.

### 5. Context graph (AWS Memgraph)

Memgraph does **not** run on Railway. Graph storage is on **AWS EC2**; gateway connects over the public internet using Railway static outbound IPs (allowlisted on the AWS security group).

1. Provision AWS Memgraph: `infra/aws/memgraph/deploy.sh`
2. Enable **Static Outbound IPs** on `collabute-gateway` and `collabute-cron` (DEV + PROD)
3. Run `infra/aws/memgraph/harden-security-group.sh`
4. Set on **collabute-gateway** per environment:

| Variable | Value |
|----------|-------|
| `GRAPH_DB_URI` | `bolt://<eip-from-.state.json>:7687` |
| `GRAPH_DB_USERNAME` | `gateway` |
| `GRAPH_DB_PASSWORD` | from SSM or `infra/aws/memgraph/.state.json` |

5. Redeploy gateway

See [infra/aws/memgraph/README.md](../infra/aws/memgraph/README.md).

### 6. Configure Custom Domain (Optional)

1. Go to Gateway service → Settings → Public Networking
2. Add custom domain: `api.collabute.ai`
3. Configure DNS records as instructed by Railway
4. Enable HTTPS (automatic with Railway)

### 7. Update WorkOS Redirect URIs

In your WorkOS dashboard, add the production redirect URIs:

```
https://api.collabute.ai/api/auth/callback
https://api.collabute.ai/api/auth/desktop/callback
collabute://auth/callback
```

## Verification

### Health Check

```bash
# Simple health check
curl https://api.collabute.ai/healthz
# Response: {"status":"ok"}

# Detailed health check
curl https://api.collabute.ai/gateway-health
# Response:
# {
#   "status": "healthy",
#   "timestamp": "2024-01-01T00:00:00.000Z",
#   "uptime": 3600,
#   "version": "1.0.0",
#   "checks": {
#     "database": "healthy",
#     "services": {
#       "meeting": "healthy",
#       "task": "healthy",
#       "communication": "healthy"
#     }
#   }
# }
```

### Test Authenticated Request

```bash
curl https://api.collabute.ai/api/meetings \
  -H "Authorization: Bearer <your_access_token>" \
  -H "Content-Type: application/json"
```

## Client Configuration

### Frontend Application

```typescript
// config.ts
export const API_URL =
  process.env.NODE_ENV === 'production' ? 'https://api.collabute.ai' : 'http://localhost:8080';

// All API calls go through the gateway
const response = await fetch(`${API_URL}/api/meetings`, {
  headers: {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
  },
});
```

### Desktop Application

```env
# .env.production
COLLABUTE_API_URL=https://api.collabute.ai
```

## Route Mapping

The gateway routes requests based on URL patterns:

| Pattern                | Backend Service       | WebSocket |
| ---------------------- | --------------------- | --------- |
| `/api/meetings*`       | Meeting Service       | No        |
| `/api/audio*`          | Meeting Service       | No        |
| `/api/transcriptions*` | Meeting Service       | No        |
| `/ws/meetings*`        | Meeting Service       | Yes       |
| `/api/tasks*`          | Task Service          | No        |
| `/api/linear*`         | Task Service          | No        |
| `/api/slack*`          | Communication Service | No        |
| `/api/notifications*`  | Communication Service | No        |
| `/ws/notifications*`   | Communication Service | Yes       |

## Troubleshooting

### Service Health Check Failing

1. Verify the service is running in Railway dashboard
2. Check the internal hostname is correct
3. Verify the service port matches the configuration
4. Check Railway logs for errors

```bash
# View gateway logs
railway logs -s collabute-gateway
```

### Authentication Errors

1. Verify WorkOS environment variables are set correctly
2. Check that `WORKOS_COOKIE_PASSWORD` is at least 32 characters
3. Verify redirect URIs are configured in WorkOS dashboard
4. Check `APP_URL` matches your gateway's public URL

### Database Connection Issues

1. Verify `DATABASE_URL` is using Railway's reference variable: `${{Postgres.DATABASE_URL}}`
2. Check PostgreSQL service is running
3. Verify network connectivity in Railway dashboard

### Requests Not Reaching Backend

1. Check gateway logs for routing information
2. Verify `*_SERVICE_URL` environment variables are set
3. Confirm backend services are on the same Railway project (required for private networking)
4. Test internal connectivity:
   ```bash
   # From gateway service shell
   curl http://collabute-meeting-service.railway.internal:3001/healthz
   ```

## Scaling

Railway automatically handles:

- Load balancing for multiple instances
- SSL/TLS termination
- DDoS protection

To scale the gateway:

1. Go to Gateway service → Settings
2. Adjust the number of instances or enable autoscaling

## Monitoring

- **Railway Dashboard**: View logs, metrics, and deployment status
- **Gateway Health Endpoint**: `/gateway-health` for programmatic monitoring
- **External Monitoring**: Configure uptime monitoring on `/healthz`

## Security Considerations

1. **Never expose backend services publicly** - All traffic should go through the gateway
2. **Use Railway's private networking** - Services communicate internally
3. **Rotate secrets regularly** - WorkOS API keys, cookie passwords
4. **Enable Railway's DDoS protection** - Automatic with public domains
5. **Monitor authentication failures** - Check logs for suspicious activity
