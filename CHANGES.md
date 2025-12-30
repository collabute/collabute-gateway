# Gateway Changes Summary

## Overview

The Collabute Gateway has been enhanced to support multi-service routing and WebSocket proxying. These changes enable the gateway to intelligently route requests to different backend microservices and handle real-time WebSocket connections.

## Changes Made

### 1. Multi-Service Routing Configuration

**File: `src/routing/config/routes.json`**

- Added `services` configuration for three backend services:
  - Meeting Service (Port 3001) - WebSocket enabled
  - Task Service (Port 3004) - WebSocket disabled
  - Communication Service (Port 3002) - WebSocket enabled

- Added `routes` array to map URL patterns to services:
  - Meeting-related endpoints → Meeting Service
  - Task/Linear endpoints → Task Service
  - Slack/Notification endpoints → Communication Service
  - WebSocket routes for real-time features

### 2. Type System Updates

**File: `src/routing/types.ts`**

- Added `ServiceBackend` interface for service configuration
- Updated `RouteConfig` to support multiple services
- Enhanced `RouteMatch` to include:
  - Target service name
  - Service-specific backend URL
  - Service-specific timeout

### 3. Route Registry Service

**File: `src/routing/services/static-route-registry.service.ts`**

- Updated `getRouteMatch()` to return full routing information
- Added pattern matching for service routes
- Improved regex pattern matching (`*` now matches any characters, not just single path segments)
- Added fallback to meeting service for unmatched routes
- Deprecated `getBackendUrl()` and `getBackendTimeout()` (kept for backward compatibility)

### 4. HTTP Proxy Service

**File: `src/proxy/services/http-proxy.service.ts`**

- Updated to use `RouteMatch` from route registry
- Now routes to service-specific backend URLs
- Respects per-service timeout configurations
- Enhanced logging to show target service name

### 5. WebSocket Proxy Service

**File: `src/proxy/services/websocket-proxy.service.ts` (NEW)**

- Created new service for WebSocket proxying
- Handles WebSocket upgrade requests
- Establishes bidirectional connections between client and backend
- Forwards messages in both directions
- Manages connection lifecycle (open, close, error)
- Forwards user context headers to backend WebSocket

### 6. Application Bootstrap

**File: `src/main.ts`**

- Added WebSocket upgrade handler
- Integrated `WebSocketProxyService`
- Enhanced startup logging to show all configured services
- Fixed cookie-parser import for compatibility

### 7. Configuration Schema

**File: `src/config/config.types.ts`**

- Added optional service-specific URL environment variables:
  - `MEETING_SERVICE_URL`
  - `TASK_SERVICE_URL`
  - `COMMUNICATION_SERVICE_URL`
- Maintained backward compatibility with `BACKEND_URL`

### 8. Environment Configuration

**File: `.env.example`**

- Added comments for new service URLs
- Documented optional overrides
- Clarified legacy vs new configuration

### 9. Dependencies

**File: `package.json`**

- Added `ws` package for WebSocket support (v8.18.3)
- Added `@types/ws` for TypeScript definitions (v8.18.1)

### 10. Test Updates

**Files:**
- `src/routing/services/static-route-registry.service.spec.ts`
- `src/proxy/services/http-proxy.service.spec.ts`

Updated tests to match new routing behavior:
- Multi-service routing tests
- WebSocket handler type tests
- Service-specific URL and timeout tests

### 11. Documentation

**New Files:**
- `MULTI-SERVICE-ROUTING.md` - Comprehensive guide to multi-service routing and WebSocket proxying
- `CHANGES.md` - This file

**Updated Files:**
- `CLAUDE.md` - Added multi-service routing documentation

## Breaking Changes

None! The changes are backward compatible:

- `BACKEND_URL` still works but is deprecated
- Routes in `routes.json` take precedence
- Existing routes default to meeting service if no match found
- All authentication and session handling remains unchanged

## New Features

### 1. Multi-Service Routing

The gateway can now route to different backend services based on URL patterns:

```bash
# Routes to Meeting Service
curl http://localhost:8080/api/meetings

# Routes to Task Service
curl http://localhost:8080/api/tasks

# Routes to Communication Service
curl http://localhost:8080/api/slack
```

### 2. WebSocket Proxying

Real-time WebSocket connections are now supported:

```javascript
// Client connects through gateway
const ws = new WebSocket('ws://localhost:8080/ws/meetings/123');

// Gateway proxies to meeting service
// ws://meeting-service:3001/ws/meetings/123

ws.onmessage = (event) => {
  console.log('Real-time update:', event.data);
};
```

### 3. Service-Specific Configuration

Each service can have different:
- Base URL
- Timeout duration
- WebSocket support enabled/disabled

### 4. Pattern-Based Routing

Flexible pattern matching with wildcards:
- `/api/meetings*` matches `/api/meetings`, `/api/meetings/123`, `/api/meetings/123/participants`
- `/ws/notifications*` matches all notification WebSocket paths

## Migration Guide

### For Developers

1. **No immediate action required** - Existing configuration works
2. **Optional**: Set service-specific URLs in `.env`:
   ```env
   MEETING_SERVICE_URL=http://localhost:3001
   TASK_SERVICE_URL=http://localhost:3004
   COMMUNICATION_SERVICE_URL=http://localhost:3002
   ```
3. **Optional**: Remove deprecated `BACKEND_URL` once comfortable with new routing

### For Backend Services

WebSocket-enabled services should:
1. Implement WebSocket handlers at expected paths (e.g., `/ws/meetings/:id`)
2. Handle user context from headers (`x-user-id`, `x-organization-id`)
3. Support standard WebSocket upgrade protocol

## Testing

### Run Tests
```bash
cd collabute-gateway
bun test
```

### Test Routing Manually

**HTTP Requests:**
```bash
# Test each service
curl http://localhost:8080/api/meetings
curl http://localhost:8080/api/tasks
curl http://localhost:8080/api/slack
```

**WebSocket Connections:**
```javascript
// Meeting WebSocket
new WebSocket('ws://localhost:8080/ws/meetings/123');

// Notification WebSocket
new WebSocket('ws://localhost:8080/ws/notifications');
```

### Check Logs

Start the gateway and look for:
```
[Bootstrap] Gateway running on port 8080 in development mode
[Bootstrap] WebSocket proxy enabled for configured routes
[Bootstrap] Services configured:
[Bootstrap]   - Meeting Service: http://localhost:3001 (WS: enabled)
[Bootstrap]   - Task Service: http://localhost:3004 (WS: disabled)
[Bootstrap]   - Communication Service: http://localhost:3002 (WS: enabled)
```

## Performance Impact

- **Minimal overhead**: Route matching is O(n) where n = number of routes (currently ~10)
- **Connection reuse**: HTTP connections to backends are pooled
- **WebSocket overhead**: Each WS connection maintains 2 TCP connections (client↔gateway, gateway↔backend)

## Future Enhancements

Potential improvements for future iterations:

- [ ] Dynamic service discovery (instead of static routes.json)
- [ ] Load balancing across multiple service instances
- [ ] Circuit breaker pattern for failing services
- [ ] Health checks per service
- [ ] WebSocket authentication at gateway level
- [ ] Request/response transformation per service
- [ ] Rate limiting per service
- [ ] Metrics and monitoring per service

## Support

For questions or issues:
1. Check `MULTI-SERVICE-ROUTING.md` for detailed documentation
2. Review `routes.json` for current routing configuration
3. Check logs for routing decisions and errors
4. Verify backend services are running on expected ports

## Version Information

- Gateway Version: 1.0.0
- Changes Date: 2025-12-29
- WebSocket Support: ws@8.18.3
- NestJS Version: 11.0.0
