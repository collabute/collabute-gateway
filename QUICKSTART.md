# Quick Start Guide

## Prerequisites

- Node.js 20+
- PostgreSQL database (same as main Collabute AI backend)
- WorkOS account with API credentials

## Setup (5 minutes)

### 1. Install Dependencies

```bash
npm install
```

### 2. Configure Environment

```bash
cp .env.example .env
```

Edit `.env` with your values:

```env
# Required
DATABASE_URL=postgresql://user:pass@localhost:5432/collabute
WORKOS_API_KEY=sk_test_your_key
WORKOS_CLIENT_ID=client_your_id
WORKOS_COOKIE_PASSWORD=your_32_character_password_here
WORKOS_WEBHOOK_SECRET=whsec_your_webhook_secret

# Backend
BACKEND_URL=http://localhost:3000

# Optional
FRONTEND_URL=http://localhost:3001
```

### 3. Run Tests

```bash
npm test
npm run test:cov
```

Expected output:
```
Test Suites: 9 passed, 9 total
Tests:       50+ passed, 50+ total
Coverage:    > 80% for all metrics
```

### 4. Start Gateway

```bash
npm run start:dev
```

Expected output:
```
[Bootstrap] Gateway running on port 8080 in development mode
[Bootstrap] Backend URL: http://localhost:3000
```

### 5. Test Health Endpoints

```bash
# Simple health
curl http://localhost:8080/healthz
# {"status":"ok"}

# Detailed health
curl http://localhost:8080/gateway-health
# {
#   "status": "healthy",
#   "timestamp": "2025-12-28T...",
#   "uptime": 5.123,
#   "checks": {
#     "database": "healthy",
#     "backend": "healthy"
#   }
# }
```

## Testing Authentication

### 1. Get a Session Token

Login through the main backend:
```bash
# This redirects to WorkOS and back with a cookie
open http://localhost:3000/api/auth/login
```

### 2. Extract Cookie

From browser DevTools:
- Application → Cookies
- Copy value of `wos-session`

### 3. Test Protected Route

```bash
curl http://localhost:8080/api/meetings \
  -H "Cookie: wos-session=YOUR_SESSION_TOKEN"
```

Or with Bearer token:
```bash
curl http://localhost:8080/api/meetings \
  -H "Authorization: Bearer YOUR_SESSION_TOKEN"
```

Expected: Response from backend (proxied through gateway)

### 4. Test Without Auth

```bash
curl http://localhost:8080/api/meetings
```

Expected:
```json
{
  "success": false,
  "error": {
    "code": "UNAUTHORIZED",
    "message": "No session provided"
  },
  "timestamp": "...",
  "path": "/api/meetings"
}
```

## Common Issues

### Issue: "Configuration validation failed"
**Fix**: Check all required env vars are set, especially:
- `WORKOS_COOKIE_PASSWORD` must be 32+ characters
- `DATABASE_URL` must be valid PostgreSQL connection

### Issue: "Database not initialized"
**Fix**: Make sure PostgreSQL is running and DATABASE_URL is correct

### Issue: Health check shows backend "unhealthy"
**Fix**:
1. Make sure backend is running on BACKEND_URL
2. Check backend has `/healthz` endpoint

### Issue: CORS errors in browser
**Fix**: Add your frontend URL to .env:
```env
FRONTEND_URL=http://localhost:3001
```

## Architecture Flow

```
Client Request
    ↓
[CORS Interceptor] - Set CORS headers
    ↓
[Logging Interceptor] - Log request with ID
    ↓
[Auth Guard] - Validate session (unless public route)
    ↓
[Gateway Controller] - Proxy to backend
    ↓
[HTTP Proxy Service] - Forward with headers (X-User-ID, X-Org-ID, etc.)
    ↓
Backend Service
    ↓
[Response] - Return to client
    ↓
[Exception Filter] - Format errors if any
```

## Public Routes (No Auth Required)

- `/healthz` - Simple health
- `/gateway-health` - Detailed health
- `/api/auth/*` - All auth endpoints
- `/api/slack/oauth/callback` - Slack OAuth
- `/api/auth/google/desktop/callback` - Google OAuth
- `/api/inngest` - Inngest webhooks

## Production Deployment

1. **Build**:
```bash
npm run build
```

2. **Set Environment**:
```bash
export NODE_ENV=production
export PORT=8080
# ... other vars
```

3. **Run**:
```bash
npm run start:prod
```

4. **Health Check**:
```bash
curl http://your-gateway/healthz
```

## Monitoring

### Logs
All requests logged with:
- Request ID (for correlation)
- Method, URL, IP
- Status code, duration

Example:
```
[HTTP] → GET /api/meetings [req-123] 192.168.1.1 Mozilla/5.0...
[HTTP] ← GET /api/meetings [req-123] 200 45ms
```

### Metrics to Track
- Request rate
- Error rate (4xx, 5xx)
- Response time (p50, p95, p99)
- Backend health status
- Database connection pool

## Need Help?

Check documentation:
- `README.md` - Overview and features
- `IMPLEMENTATION.md` - Architecture details
- `docs/CODING_PRINCIPLES.md` - SOLID principles

## Next Steps

1. ✅ Gateway running locally
2. ✅ Tests passing
3. ✅ Auth working
4. 🔲 Deploy to staging
5. 🔲 Load testing
6. 🔲 Production deployment
