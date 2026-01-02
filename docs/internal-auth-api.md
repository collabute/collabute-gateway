# Internal Authentication API

This document describes the internal authentication endpoints used for service-to-service communication within the Collabute infrastructure.

## Overview

The gateway provides internal endpoints that other services (meeting, task, communication) can use to validate user tokens. These endpoints are protected by an internal service key and should only be accessible from within the internal network.

## Architecture

```
External (Public)                    Internal (Behind Firewall)
-----------------                    -------------------------
Desktop App
    |
    +-- REST/WS --> Gateway --------+--> Meeting Service
                         |          |        |
                         |          |        +--> POST /internal/auth/validate
                         |          |                      |
                         |          |                      v
                         |          |             Gateway validates token
                         |          |
                         |          +--> Task Service
                         |          |
                         |          +--> Communication Service
```

## Endpoints

### POST /internal/auth/validate

Validates a user token and returns user information. Used by other services to authenticate WebSocket connections or internal API calls.

**Headers:**

```
Content-Type: application/json
x-internal-key: <INTERNAL_SERVICE_KEY>
```

**Request Body:**

```json
{
  "token": "eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9..."
}
```

**Success Response (200):**

```json
{
  "userId": "user_01ABC123",
  "organizationId": "org_01XYZ789"
}
```

**Error Responses:**

| Status | Body                                                      | Cause                           |
| ------ | --------------------------------------------------------- | ------------------------------- |
| 400    | `{ "message": "Token is required" }`                      | Missing token in body           |
| 401    | `{ "message": "Unauthorized" }`                           | Invalid or missing internal key |
| 401    | `{ "message": "Invalid or expired token" }`               | Token validation failed         |
| 500    | `{ "message": "Internal authentication not configured" }` | INTERNAL_SERVICE_KEY not set    |

## Configuration

### Environment Variables

```bash
# Shared secret for service-to-service authentication
# Must be at least 32 characters
# Must match on all services that communicate with the gateway
INTERNAL_SERVICE_KEY=your-32-character-internal-service-key-here
```

### Generating a Secure Key

```bash
# Using openssl
openssl rand -base64 32

# Using Node.js
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

## Usage Example

### From Meeting Service (TypeScript)

```typescript
async function validateToken(
  token: string,
): Promise<{ userId: string; organizationId: string } | null> {
  const gatewayUrl = process.env.API_GATEWAY_URL;
  const internalKey = process.env.INTERNAL_SERVICE_KEY;

  const response = await fetch(`${gatewayUrl}/internal/auth/validate`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-internal-key': internalKey,
    },
    body: JSON.stringify({ token }),
  });

  if (!response.ok) {
    return null;
  }

  return response.json();
}
```

### From Any Service (curl)

```bash
curl -X POST http://gateway:8080/internal/auth/validate \
  -H "Content-Type: application/json" \
  -H "x-internal-key: your-32-character-internal-service-key-here" \
  -d '{"token": "eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9..."}'
```

## Token Validation Process

The gateway validates tokens using the following process:

1. **Check internal key**: Verify `x-internal-key` header matches `INTERNAL_SERVICE_KEY`
2. **Parse token**: Determine if token is a JWT (WorkOS access token) or sealed session
3. **Validate with WorkOS**:
   - Decode JWT to extract user ID
   - Call WorkOS API to verify user exists
   - Fetch organization memberships
4. **Return user info**: Return `userId` and `organizationId`

## Security Considerations

1. **Internal Network Only**: The `/internal/*` endpoints should only be accessible from within your internal network (behind firewall/VPC)

2. **Key Rotation**: Periodically rotate `INTERNAL_SERVICE_KEY` across all services

3. **TLS in Production**: Even on internal networks, use HTTPS for internal service communication

4. **Logging**: The gateway logs all internal auth attempts for audit purposes

5. **Rate Limiting**: Consider adding rate limiting for internal endpoints to prevent abuse

## Service Configuration

Each service that needs to validate tokens must have:

```bash
# URL to reach the gateway (internal network URL)
API_GATEWAY_URL=http://gateway:8080

# Same key as configured in the gateway
INTERNAL_SERVICE_KEY=your-32-character-internal-service-key-here
```

## Related Files

- `src/auth/internal-auth.controller.ts` - Internal auth endpoint
- `src/session/services/workos-session-validator.service.ts` - Token validation logic
- `src/config/config.types.ts` - Configuration schema
