# Multi-Service Routing and WebSocket Support

## Overview

The gateway has been updated to support routing requests to multiple backend services and proxying WebSocket connections.

## Architecture Changes

### Before (Single Backend)
```
Client → Gateway (Port 8080) → Single Backend (Port 3000)
```

### After (Multi-Service)
```
Client → Gateway (Port 8080) → Meeting Service (Port 3001)
                             → Task Service (Port 3004)
                             → Communication Service (Port 3002)
```

## Configuration

### routes.json

The routing configuration is defined in `src/routing/config/routes.json`:

```json
{
  "services": {
    "meeting": {
      "baseUrl": "http://localhost:3001",
      "timeout": 30000,
      "wsEnabled": true
    },
    "task": {
      "baseUrl": "http://localhost:3004",
      "timeout": 30000,
      "wsEnabled": false
    },
    "communication": {
      "baseUrl": "http://localhost:3002",
      "timeout": 30000,
      "wsEnabled": true
    }
  },
  "routes": [
    {
      "pattern": "/api/meetings*",
      "service": "meeting"
    },
    {
      "pattern": "/ws/meetings*",
      "service": "meeting",
      "handlerType": "websocket"
    }
  ]
}
```

### Environment Variables

You can override service URLs using environment variables:

```env
# Optional - override defaults from routes.json
MEETING_SERVICE_URL=http://localhost:3001
TASK_SERVICE_URL=http://localhost:3004
COMMUNICATION_SERVICE_URL=http://localhost:3002
```

## Routing Rules

### HTTP Routes

| Pattern | Service | Description |
|---------|---------|-------------|
| `/api/meetings*` | meeting | Meeting CRUD, start/end |
| `/api/audio*` | meeting | Audio chunk uploads |
| `/api/transcriptions*` | meeting | Transcription results |
| `/api/tasks*` | task | Task management |
| `/api/linear*` | task | Linear integration |
| `/api/slack*` | communication | Slack integration |
| `/api/notifications*` | communication | Notifications |

### WebSocket Routes

| Pattern | Service | Description |
|---------|---------|-------------|
| `/ws/meetings*` | meeting | Real-time meeting updates |
| `/ws/notifications*` | communication | Real-time notifications |

## WebSocket Proxying

The gateway now supports WebSocket connections:

1. **Client connects**: `ws://gateway:8080/ws/meetings/123`
2. **Gateway upgrades**: Handles WebSocket handshake
3. **Backend connection**: `ws://meeting-service:3001/ws/meetings/123`
4. **Bidirectional proxy**: Messages forwarded between client and backend

### Features

- **Automatic reconnection handling**: Gateway monitors both connections
- **Header forwarding**: User context headers forwarded to backend
- **Error handling**: Graceful connection cleanup on errors
- **Service isolation**: Each service can have its own WebSocket endpoint

## Request Flow

### HTTP Request Flow

```
1. Client sends request to /api/meetings
2. Gateway receives request
3. AuthGuard validates session (unless public route)
4. StaticRouteRegistryService.getRouteMatch('/api/meetings')
   → Returns: { service: 'meeting', backendUrl: 'http://localhost:3001', ... }
5. HttpProxyService proxies to meeting service
6. Response returned to client
```

### WebSocket Request Flow

```
1. Client initiates WebSocket upgrade to /ws/meetings/123
2. Gateway receives 'upgrade' event
3. WebSocketProxyService.proxyWebSocket()
4. Creates backend WebSocket connection to meeting service
5. Establishes bidirectional message forwarding
6. Both connections monitored for close/error events
```

## Handler Types

The gateway supports four handler types:

- **standard**: Regular HTTP requests (default)
- **websocket**: WebSocket connections
- **webhook**: External webhooks (Inngest, etc.)
- **file-upload**: Large file uploads with streaming

## Adding a New Service

To add a new service:

1. **Update routes.json**:
```json
{
  "services": {
    "newservice": {
      "baseUrl": "http://localhost:3005",
      "timeout": 30000,
      "wsEnabled": false
    }
  },
  "routes": [
    {
      "pattern": "/api/newservice*",
      "service": "newservice"
    }
  ]
}
```

2. **Update types** (if needed):
```typescript
// src/routing/types.ts
export interface RouteConfig {
  services: {
    meeting: ServiceBackend;
    task: ServiceBackend;
    communication: ServiceBackend;
    newservice: ServiceBackend; // Add here
  };
  // ...
}
```

3. **Restart gateway**: Changes are loaded on startup

## Testing

### Test HTTP Routing

```bash
# Test meeting service route
curl http://localhost:8080/api/meetings \
  -H "Cookie: wos-session=YOUR_TOKEN"

# Test task service route
curl http://localhost:8080/api/tasks \
  -H "Cookie: wos-session=YOUR_TOKEN"
```

### Test WebSocket Routing

```javascript
// Client-side WebSocket connection
const ws = new WebSocket('ws://localhost:8080/ws/meetings/123');

ws.onopen = () => {
  console.log('Connected to meeting WebSocket');
  ws.send(JSON.stringify({ type: 'ping' }));
};

ws.onmessage = (event) => {
  console.log('Message from server:', event.data);
};
```

## Migration Guide

### From Single Backend to Multi-Service

If you were using the old `BACKEND_URL` configuration:

1. **No immediate changes required**: The `BACKEND_URL` is still supported for backward compatibility
2. **Routes in routes.json take precedence**: New routes will override the old backend
3. **Gradually migrate**: Update your routes.json to add service-specific routing
4. **Remove BACKEND_URL**: Once all routes are configured, you can remove `BACKEND_URL`

### Updating Client Code

No client changes required! The gateway maintains the same API contract:

- Same authentication flow
- Same request/response format
- Same error handling
- Same headers

## Troubleshooting

### Route not matching

Check logs for warnings:
```
[StaticRouteRegistryService] No route match found for /api/unknown, defaulting to meeting service
```

Add the route to routes.json or check pattern syntax.

### WebSocket connection failing

1. Check service has `wsEnabled: true` in routes.json
2. Verify backend service supports WebSocket at that path
3. Check firewall/proxy settings allow WebSocket upgrades
4. Review logs for connection errors

### Service timeout

Adjust timeout in routes.json:
```json
{
  "services": {
    "meeting": {
      "timeout": 60000  // Increase to 60 seconds
    }
  }
}
```

## Performance Considerations

- **Connection pooling**: The gateway reuses HTTP connections to backend services
- **WebSocket overhead**: Each WebSocket connection maintains two TCP connections (client↔gateway, gateway↔backend)
- **Timeout management**: Each service can have its own timeout configuration
- **Health checks**: Use `/gateway-health` to monitor all service connections

## Security

- **Authentication**: Still handled at the gateway level
- **User context**: Headers (`x-user-id`, `x-organization-id`) forwarded to all services
- **WebSocket security**: Session validation can be added in backend services
- **Service isolation**: Services cannot access each other directly through the gateway

## Future Enhancements

- [ ] Dynamic service discovery
- [ ] Load balancing across multiple instances
- [ ] Circuit breaker pattern for failing services
- [ ] Request/response transformation per service
- [ ] WebSocket authentication at gateway level
- [ ] Metrics and monitoring per service
