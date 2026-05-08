import { createHmac } from 'crypto';
import type { IncomingMessage } from 'http';
import httpProxy = require('http-proxy');
import type { Duplex } from 'stream';
import { WebSocketProxyService } from './websocket-proxy.service';
import type { IRouteRegistry } from '@/routing/interfaces/route-registry.interface';
import type { ISessionEnricher, ISessionValidator } from '@/session/interfaces/session-validator.interface';
import type { RequestUser, SessionUser } from '@/session/types';
import type { ConfigService } from '@/config/config.service';
import { INTERNAL_CONTEXT_HEADER } from '../internal-context';

const mockProxy = {
  once: jest.fn(),
  ws: jest.fn(),
  close: jest.fn(),
};

type MockClientRequest = {
  removeHeader: jest.Mock;
  setHeader: jest.Mock;
};

describe('WebSocketProxyService', () => {
  const internalKey = 'k'.repeat(32);
  let service: WebSocketProxyService;
  let routeRegistry: jest.Mocked<IRouteRegistry>;
  let sessionValidator: jest.Mocked<ISessionValidator>;
  let sessionEnricher: jest.Mocked<ISessionEnricher>;
  let createProxyServerSpy: jest.SpiedFunction<typeof httpProxy.createProxyServer>;

  beforeEach(() => {
    createProxyServerSpy = jest
      .spyOn(httpProxy, 'createProxyServer')
      .mockReturnValue(mockProxy as unknown as httpProxy);
    mockProxy.once.mockReset();
    mockProxy.ws.mockReset();
    mockProxy.close.mockReset();
    mockProxy.once.mockReturnValue(mockProxy);

    routeRegistry = {
      isPublicRoute: jest.fn(),
      getRouteMatch: jest.fn().mockReturnValue({
        isPublic: false,
        handlerType: 'websocket',
        service: 'meeting',
        backendUrl: 'http://meeting-service',
        timeout: 30000,
      }),
      getBackendUrl: jest.fn(),
      getBackendTimeout: jest.fn(),
    };

    sessionValidator = {
      validateSession: jest.fn(),
    };

    sessionEnricher = {
      enrichUser: jest.fn(),
    };

    service = new WebSocketProxyService(
      routeRegistry,
      {
        get: jest.fn((key: string) => (key === 'INTERNAL_SERVICE_KEY' ? internalKey : undefined)),
      } as unknown as ConfigService,
      sessionValidator,
      sessionEnricher,
    );
  });

  afterEach(() => {
    createProxyServerSpy.mockRestore();
  });

  it('rejects websocket upgrades without a session token', async () => {
    const socket = createSocket();

    await service.proxyWebSocket({
      request: createRequest(),
      socket,
      head: Buffer.alloc(0),
    });

    expect(sessionValidator.validateSession).not.toHaveBeenCalled();
    expect(socket.write).toHaveBeenCalledWith(expect.stringContaining('401 Unauthorized'));
    expect(socket.destroy).toHaveBeenCalled();
  });

  it('rejects websocket upgrades with an invalid session token', async () => {
    const socket = createSocket();
    sessionValidator.validateSession.mockResolvedValue(null);

    await service.proxyWebSocket({
      request: createRequest({ authorization: 'Bearer bad-token' }),
      socket,
      head: Buffer.alloc(0),
    });

    expect(sessionValidator.validateSession).toHaveBeenCalledWith('bad-token');
    expect(sessionEnricher.enrichUser).not.toHaveBeenCalled();
    expect(socket.write).toHaveBeenCalledWith(expect.stringContaining('401 Unauthorized'));
    expect(socket.destroy).toHaveBeenCalled();
  });

  it('builds a signed internal context for authenticated websocket upgrades', () => {
    const request = createRequest({ 'x-request-id': 'req-1' });
    const user = createUser();

    const headers = (
      service as unknown as {
        buildBackendHeaders: (
          request: IncomingMessage,
          user: RequestUser,
        ) => Record<string, string>;
      }
    ).buildBackendHeaders(request, user);

    const signedContext = headers[INTERNAL_CONTEXT_HEADER];
    const [payload, signature] = signedContext.split('.');
    const expectedSignature = createHmac('sha256', internalKey)
      .update(payload)
      .digest('base64url');
    const decodedPayload = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      userId: string;
      organizationId: string;
      requestId: string;
    };

    expect(signature).toBe(expectedSignature);
    expect(decodedPayload).toEqual(
      expect.objectContaining({
        userId: 'user-1',
        organizationId: 'org-1',
        requestId: 'req-1',
      }),
    );
    expect(headers['X-User-ID']).toBe('user-1');
    expect(headers['X-Organization-ID']).toBe('org-1');
  });

  it('proxies authenticated websocket upgrades with a transparent upgrade proxy', async () => {
    const socket = createSocket();
    const request = createRequest({
      authorization: 'Bearer valid-token',
      'x-user-id': 'spoofed-user',
      [INTERNAL_CONTEXT_HEADER]: 'spoofed-context',
    });
    const user = createUser();
    const sessionUser = createSessionUser();

    sessionValidator.validateSession.mockResolvedValue(sessionUser);
    sessionEnricher.enrichUser.mockResolvedValue(user);

    await service.proxyWebSocket({
      request,
      socket,
      head: Buffer.alloc(0),
    });

    expect(createProxyServerSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        target: 'ws://meeting-service',
        ws: true,
        changeOrigin: true,
        xfwd: true,
        proxyTimeout: 30000,
        timeout: 30000,
      }),
    );
    expect(request.headers['x-user-id']).toBeUndefined();
    expect(request.headers[INTERNAL_CONTEXT_HEADER]).toBeUndefined();
    expect(mockProxy.ws).toHaveBeenCalledWith(
      request,
      socket,
      Buffer.alloc(0),
      expect.objectContaining({
        target: 'ws://meeting-service',
        ws: true,
        headers: expect.objectContaining({
          'X-User-ID': 'user-1',
          'X-Organization-ID': 'org-1',
          [INTERNAL_CONTEXT_HEADER]: expect.any(String),
        }),
      }),
    );
  });

  it('applies signed backend headers on the proxied upgrade request', async () => {
    const socket = createSocket();
    const request = createRequest({ authorization: 'Bearer valid-token' });
    const user = createUser();
    const sessionUser = createSessionUser();
    const proxyReq: MockClientRequest = {
      removeHeader: jest.fn(),
      setHeader: jest.fn(),
    };

    sessionValidator.validateSession.mockResolvedValue(sessionUser);
    sessionEnricher.enrichUser.mockResolvedValue(user);

    await service.proxyWebSocket({
      request,
      socket,
      head: Buffer.alloc(0),
    });

    const proxyReqWsCall = mockProxy.once.mock.calls.find(([event]) => event === 'proxyReqWs');
    expect(proxyReqWsCall).toBeDefined();

    const applyHeaders = proxyReqWsCall?.[1] as (proxyReq: MockClientRequest) => void;
    applyHeaders(proxyReq);

    expect(proxyReq.removeHeader).toHaveBeenCalledWith('x-user-id');
    expect(proxyReq.removeHeader).toHaveBeenCalledWith(INTERNAL_CONTEXT_HEADER);
    expect(proxyReq.setHeader).toHaveBeenCalledWith('X-User-ID', 'user-1');
    expect(proxyReq.setHeader).toHaveBeenCalledWith('X-Organization-ID', 'org-1');
    expect(proxyReq.setHeader).toHaveBeenCalledWith(
      INTERNAL_CONTEXT_HEADER,
      expect.any(String),
    );
  });
});

function createRequest(headers: Record<string, string> = {}): IncomingMessage {
  return {
    url: '/ws/meetings',
    headers,
    socket: { remoteAddress: '127.0.0.1' },
  } as unknown as IncomingMessage;
}

function createSocket(): Duplex & { write: jest.Mock; destroy: jest.Mock } {
  return {
    write: jest.fn(),
    destroy: jest.fn(),
  } as unknown as Duplex & { write: jest.Mock; destroy: jest.Mock };
}

function createUser(): RequestUser {
  return {
    id: 'user-1',
    email: 'user@example.com',
    name: 'User One',
    image: null,
    emailVerified: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    session: {
      id: 'session-1',
      userId: 'user-1',
      token: 'session-token',
      expiresAt: new Date(Date.now() + 3600_000),
      createdAt: new Date(),
      updatedAt: new Date(),
      ipAddress: null,
      userAgent: null,
      activeOrganizationId: 'org-1',
    },
    activeOrganizationId: 'org-1',
    membership: {
      id: 'membership-1',
      organizationId: 'org-1',
      userId: 'user-1',
      role: 'admin',
      createdAt: new Date(),
    },
    permissions: ['meeting:write'],
    slackIdentity: null,
  };
}

function createSessionUser(): SessionUser {
  return {
    id: 'user-1',
    workosId: 'workos-user-1',
    email: 'user@example.com',
    name: 'User One',
    image: null,
    organizationId: 'org-1',
  };
}
