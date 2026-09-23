jest.mock('@/intelligence/retrieval/retrieval.service', () => ({ RetrievalService: class {} }));
import { Test, TestingModule } from '@nestjs/testing';
import { HttpProxyService } from './http-proxy.service';
import { ConfigService } from '@/core/config/config.service';
import { ROUTE_REGISTRY } from '@/edge/routing/interfaces/route-registry.interface';
import { RetrievalService } from '@/intelligence/retrieval/retrieval.service';
import type { ProxyContext } from '../types';
import type { Request, Response } from 'express';
import { signInternalContext } from '../internal-context';
import { EventEmitter } from 'node:events';
import { DOCUMENT_CONTEXT_SERVICE } from '@/product/documents/documents.tokens';

describe('HttpProxyService', () => {
  let service: HttpProxyService;
  let mockRouteRegistry: {
    getRouteMatch: jest.Mock;
  };
  let fetchMock: jest.Mock;
  let mockConfigService: { get: jest.Mock };
  let augmentDocuments: jest.Mock;

  beforeEach(async () => {
    mockRouteRegistry = {
      getRouteMatch: jest.fn().mockReturnValue({
        isPublic: false,
        handlerType: 'standard',
        service: 'meeting',
        backendUrl: 'http://localhost:3001',
        timeout: 30000,
      }),
    };

    mockConfigService = {
      get: jest.fn(),
    };
    augmentDocuments = jest.fn(async (_actor, body) => body);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        HttpProxyService,
        { provide: DOCUMENT_CONTEXT_SERVICE, useValue: { augment: augmentDocuments } },
        {
          provide: ConfigService,
          useValue: mockConfigService,
        },
        {
          provide: ROUTE_REGISTRY,
          useValue: mockRouteRegistry,
        },
        {
          provide: RetrievalService,
          useValue: {
            search: jest.fn(),
          },
        },
      ],
    }).compile();

    service = module.get<HttpProxyService>(HttpProxyService);
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.resetAllMocks();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('should have route registry available', () => {
    expect(service).toBeDefined();
    expect(mockRouteRegistry.getRouteMatch).toBeDefined();
  });

  it('emits a terminal error when an SSE upstream closes without done or error', async () => {
    mockRouteRegistry.getRouteMatch.mockReturnValue({
      isPublic: false,
      handlerType: 'sse',
      service: 'meeting',
      backendUrl: 'http://localhost:3001',
      timeout: 30000,
    });
    const encoder = new TextEncoder();
    fetchMock.mockResolvedValue({
      status: 200,
      headers: new Headers(),
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify({ type: 'chunk', content: 'Hello' })}\n\n`),
          );
          controller.close();
        },
      }),
    });
    const responseEmitter = new EventEmitter();
    const writes: string[] = [];
    const response = Object.assign(responseEmitter, {
      writableEnded: false,
      destroyed: false,
      status: jest.fn().mockReturnThis(),
      setHeader: jest.fn(),
      flushHeaders: jest.fn(),
      write: jest.fn((value: string) => {
        writes.push(value);
        return true;
      }),
      end: jest.fn(function (this: { writableEnded: boolean }) {
        this.writableEnded = true;
      }),
      socket: { setNoDelay: jest.fn() },
    }) as unknown as Response;
    const request = {
      method: 'POST',
      path: '/api/chat/stream',
      url: '/api/chat/stream',
      headers: {},
      body: { message: 'Hello' },
      protocol: 'https',
      ip: '127.0.0.1',
      socket: { remoteAddress: '127.0.0.1' },
      get: jest.fn().mockReturnValue('api.collabute.test'),
    } as unknown as Request;

    const augmented = {
      message: 'Hello',
      documents: [
        {
          id: 'doc_1',
          name: 'Pricing',
          label: 'Section 1',
          index: 0,
          content: 'Saved excerpt',
          citationUrl: 'https://documents.collabute.com/doc_1?section=0',
          origin: 'retrieved',
        },
      ],
    };
    augmentDocuments.mockResolvedValueOnce(augmented);
    await service.proxyRequest({ request, response, requestId: 'req-sse-1', userId: 'verified-user', organizationId: 'verified-org' });

    expect(augmentDocuments).toHaveBeenCalledWith(
      { userId: 'verified-user', organizationId: 'verified-org', role: undefined },
      { message: 'Hello' },
    );
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual(augmented);
    expect(writes.join('')).toContain('"type":"chunk"');
    expect(writes.join('')).toContain('"type":"error"');
    expect(response.end).toHaveBeenCalled();
  });

  it('does not append an error after an explicit terminal SSE event', async () => {
    mockRouteRegistry.getRouteMatch.mockReturnValue({
      isPublic: false,
      handlerType: 'sse',
      service: 'meeting',
      backendUrl: 'http://localhost:3001',
      timeout: 30000,
    });
    const encoder = new TextEncoder();
    fetchMock.mockResolvedValue({
      status: 200,
      headers: new Headers(),
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'done' })}\n\n`));
          controller.close();
        },
      }),
    });
    const responseEmitter = new EventEmitter();
    const writes: string[] = [];
    const response = Object.assign(responseEmitter, {
      writableEnded: false,
      destroyed: false,
      status: jest.fn().mockReturnThis(),
      setHeader: jest.fn(),
      flushHeaders: jest.fn(),
      write: jest.fn((value: string) => {
        writes.push(value);
        return true;
      }),
      end: jest.fn(function (this: { writableEnded: boolean }) {
        this.writableEnded = true;
      }),
      socket: { setNoDelay: jest.fn() },
    }) as unknown as Response;
    const request = {
      method: 'POST',
      path: '/api/chat/stream',
      url: '/api/chat/stream',
      headers: {},
      body: { message: 'Hello' },
      protocol: 'https',
      ip: '127.0.0.1',
      socket: { remoteAddress: '127.0.0.1' },
      get: jest.fn().mockReturnValue('api.collabute.test'),
    } as unknown as Request;

    await service.proxyRequest({ request, response, requestId: 'req-sse-2' });

    expect(writes.join('')).toContain('"type":"done"');
    expect(writes.join('')).not.toContain('"type":"error"');
  });

  it.each([
    {
      method: 'GET',
      path: '/api/meeting-capture/sessions',
      url: '/api/meeting-capture/sessions?status=ACTIVE&limit=25',
      target: 'http://localhost:3001/meeting-capture/sessions?status=ACTIVE&limit=25',
      body: undefined,
      idempotencyKey: undefined,
    },
    {
      method: 'POST',
      path: '/api/meeting-capture/manual',
      url: '/api/meeting-capture/manual?source=dashboard',
      target: 'http://localhost:3001/meeting-capture/manual?source=dashboard',
      body: { meetingUrl: 'https://meet.google.com/abc-defg-hij' },
      idempotencyKey: 'capture-manual-create-1',
    },
    {
      method: 'PUT',
      path: '/api/meeting-capture/policies/policy-1',
      url: '/api/meeting-capture/policies/policy-1?expectedVersion=2',
      target: 'http://localhost:3001/meeting-capture/policies/policy-1?expectedVersion=2',
      body: { mode: 'AUTO_JOIN' },
      idempotencyKey: 'capture-policy-update-1',
    },
    {
      method: 'PATCH',
      path: '/api/meeting-capture/sessions/session-1',
      url: '/api/meeting-capture/sessions/session-1?action=cancel&source=dashboard',
      target:
        'http://localhost:3001/meeting-capture/sessions/session-1?action=cancel&source=dashboard',
      body: { reasonCode: 'USER_REQUESTED' },
      idempotencyKey: 'capture-cancel-session-1',
    },
  ])(
    'proxies protected meeting-capture $method with its query, body, idempotency, and signed context',
    async ({ method, path, url, target, body, idempotencyKey }) => {
      mockConfigService.get.mockImplementation((key: string) =>
        key === 'INTERNAL_SERVICE_KEY' ? 'test-internal-secret' : undefined,
      );
      fetchMock.mockResolvedValue({
        status: 202,
        headers: new Headers({ 'content-type': 'application/json' }),
        text: jest.fn().mockResolvedValue(JSON.stringify({ accepted: true })),
      });
      const now = 1_783_720_000_000;
      jest.spyOn(Date, 'now').mockReturnValue(now);

      const requestHeaders: Record<string, string> = {
        'content-type': 'application/json',
        'x-collabute-internal-context': 'forged.unsigned',
        'x-capture-surface': 'DESKTOP',
        'x-capture-installation-id': 'raw-secret-installation-id',
      };
      if (idempotencyKey) requestHeaders['idempotency-key'] = idempotencyKey;
      const request = {
        method,
        path,
        url,
        headers: requestHeaders,
        body,
        protocol: 'https',
        ip: '127.0.0.1',
        socket: { remoteAddress: '127.0.0.1' },
        get: jest.fn().mockReturnValue('gateway.collabute.test'),
      } as unknown as Request;
      const response = {
        status: jest.fn().mockReturnThis(),
        setHeader: jest.fn(),
        send: jest.fn(),
      } as unknown as Response;

      await service.proxyRequest({
        request,
        response,
        requestId: 'req-capture-1',
        userId: 'user-1',
        organizationId: 'org-1',
        userEmail: 'user@example.com',
        userName: 'Capture User',
        userRole: 'owner',
        userPermissions: 'meeting:write',
        captureSurface: 'WEB',
        captureClientSessionId: 'capture-client-session-1',
        captureMembershipId: 'member-1',
        captureProvenanceVersion: 2,
        captureProvenanceExpiresAt: now + 300_000,
        verifiedSessionExpiresAt: now + 30_000,
      });

      expect(mockRouteRegistry.getRouteMatch).toHaveBeenCalledWith(path);
      const expectedHeaders: Record<string, string> = {
        'X-Request-ID': 'req-capture-1',
        'X-User-ID': 'user-1',
        'X-Organization-ID': 'org-1',
      };
      if (idempotencyKey) expectedHeaders['idempotency-key'] = idempotencyKey;
      expect(fetchMock).toHaveBeenCalledWith(
        target,
        expect.objectContaining({
          method,
          headers: expect.objectContaining(expectedHeaders),
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
      );
      const headers = fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>;
      if (!idempotencyKey) expect(headers).not.toHaveProperty('idempotency-key');
      const signedContext = headers['x-collabute-internal-context'];
      expect(signedContext).not.toBe('forged.unsigned');
      const payload = JSON.parse(
        Buffer.from(signedContext.split('.')[0], 'base64url').toString('utf8'),
      ) as Parameters<typeof signInternalContext>[0];
      expect(payload).toMatchObject({
        version: 2,
        audience: 'meeting',
        method,
        path: path.replace(/^\/api/, ''),
        userId: 'user-1',
        organizationId: 'org-1',
        requestId: 'req-capture-1',
        iat: now,
        exp: now + 30_000,
        captureSurface: 'WEB',
        captureClientSessionId: 'capture-client-session-1',
        captureMembershipId: 'member-1',
        captureProvenanceVersion: 2,
        captureProvenanceExpiresAt: now + 300_000,
      });
      expect(payload.jti).toEqual(expect.any(String));
      expect(payload.captureBinding).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(payload)).not.toContain('raw-secret-installation-id');
      expect(headers).not.toHaveProperty('x-capture-surface');
      expect(headers).not.toHaveProperty('x-capture-installation-id');
      expect(signedContext).toBe(signInternalContext(payload, 'test-internal-secret'));
      expect(response.status).toHaveBeenCalledWith(202);
    },
  );

  it('should forward redirect responses without following them', async () => {
    const setHeader = jest.fn();
    const status = jest.fn().mockReturnThis();
    const send = jest.fn();

    const context = {
      request: {
        method: 'GET',
        path: '/api/slack/oauth/callback',
        url: '/api/slack/oauth/callback?code=test&state=org_123',
        headers: {},
        protocol: 'https',
        get: jest.fn().mockReturnValue('api.collabute.ai'),
        ip: '127.0.0.1',
        socket: { remoteAddress: '127.0.0.1' },
      },
      response: {
        status,
        setHeader,
        send,
      },
      requestId: 'req_123',
    } as unknown as ProxyContext;

    const originalFetch = global.fetch;
    const fetchMock = jest.fn().mockResolvedValue({
      status: 302,
      headers: new Headers({
        location: 'https://app.collabute.com/settings/integrations?slack=connected',
      }),
      text: jest.fn().mockResolvedValue(''),
    } as unknown as Response);
    global.fetch = fetchMock as unknown as typeof fetch;

    await service.proxyRequest(context);

    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:3001/slack/oauth/callback?code=test&state=org_123',
      expect.objectContaining({
        redirect: 'manual',
      }),
    );
    expect(status).toHaveBeenCalledWith(302);
    expect(setHeader).toHaveBeenCalledWith(
      'location',
      'https://app.collabute.com/settings/integrations?slack=connected',
    );
    expect(send).toHaveBeenCalledWith('');

    global.fetch = originalFetch;
  });

  it('forwards google calendar webhook headers for public proxy requests', async () => {
    mockRouteRegistry.getRouteMatch.mockReturnValue({
      isPublic: true,
      handlerType: 'standard',
      service: 'meeting',
      backendUrl: 'http://meeting-service:3001',
      timeout: 30000,
    });

    fetchMock.mockResolvedValue({
      status: 202,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: jest.fn().mockResolvedValue(JSON.stringify({ accepted: true })),
    });

    const response = {
      status: jest.fn().mockReturnThis(),
      setHeader: jest.fn(),
      send: jest.fn(),
    } as unknown as Response;

    const request = {
      method: 'POST',
      path: '/api/calendar/webhooks/google',
      url: '/api/calendar/webhooks/google',
      headers: {
        'content-type': 'application/json',
        'x-goog-channel-id': 'channel-123',
        'x-goog-resource-id': 'resource-456',
        'x-goog-resource-state': 'exists',
      },
      body: {},
      protocol: 'https',
      ip: '127.0.0.1',
      socket: { remoteAddress: '127.0.0.1' },
      get: jest.fn().mockReturnValue('gateway.collabute.test'),
    } as unknown as Request;

    await service.proxyRequest({
      request,
      response,
      requestId: 'req-1',
      userId: undefined,
      organizationId: undefined,
      userEmail: undefined,
      userName: undefined,
      organizationName: undefined,
      userRole: undefined,
      userPermissions: undefined,
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'http://meeting-service:3001/calendar/webhooks/google',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          'X-Request-ID': 'req-1',
          'x-goog-channel-id': 'channel-123',
          'x-goog-resource-id': 'resource-456',
          'x-goog-resource-state': 'exists',
        }),
      }),
    );
    expect(response.status).toHaveBeenCalledWith(202);
    expect(response.send).toHaveBeenCalledWith(JSON.stringify({ accepted: true }));
  });

  it('forwards the exact Recall raw bytes, query, content type, and signature headers', async () => {
    mockRouteRegistry.getRouteMatch.mockReturnValue({
      isPublic: true,
      handlerType: 'webhook',
      service: 'meeting',
      backendUrl: 'http://meeting-service:3001',
      timeout: 30000,
    });
    fetchMock.mockResolvedValue({
      status: 204,
      headers: new Headers(),
      text: jest.fn().mockResolvedValue(''),
    });

    const rawBody = Buffer.from('{\n  "event": "bot.done",  "data": { "id": "bot_1" }\n}\n');
    const request = {
      method: 'POST',
      path: '/api/capture/webhooks/recall',
      url: '/api/capture/webhooks/recall?source=recall',
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'content-length': String(rawBody.byteLength),
        'webhook-id': 'webhook_123',
        'webhook-timestamp': '1783700000',
        'webhook-signature': 'v1,webhook-signature',
        'svix-id': 'svix_123',
        'svix-timestamp': '1783700000',
        'svix-signature': 'v1,svix-signature',
      },
      body: { event: 'bot.done', data: { id: 'bot_1' } },
      rawBody,
      protocol: 'https',
      ip: '127.0.0.1',
      socket: { remoteAddress: '127.0.0.1' },
      get: jest.fn().mockReturnValue('gateway.collabute.test'),
    } as unknown as Request;
    const response = {
      status: jest.fn().mockReturnThis(),
      setHeader: jest.fn(),
      send: jest.fn(),
    } as unknown as Response;

    await service.proxyRequest({ request, response, requestId: 'req-recall' });

    expect(fetchMock).toHaveBeenCalledWith(
      'http://meeting-service:3001/capture/webhooks/recall?source=recall',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          'content-type': 'application/json; charset=utf-8',
          'webhook-id': 'webhook_123',
          'webhook-timestamp': '1783700000',
          'webhook-signature': 'v1,webhook-signature',
          'svix-id': 'svix_123',
          'svix-timestamp': '1783700000',
          'svix-signature': 'v1,svix-signature',
        }),
      }),
    );
    const forwardedBody = fetchMock.mock.calls[0]?.[1]?.body;
    expect(Buffer.isBuffer(forwardedBody)).toBe(true);
    expect(Buffer.compare(forwardedBody as Buffer, rawBody)).toBe(0);
    expect(fetchMock.mock.calls[0]?.[1]?.headers).not.toHaveProperty('content-length');
  });

  it('should retry once when upstream closes the socket before request bytes are written', async () => {
    const setHeader = jest.fn();
    const status = jest.fn().mockReturnThis();
    const send = jest.fn();

    const context = {
      request: {
        method: 'POST',
        path: '/api/meetings/meeting-1/end',
        url: '/api/meetings/meeting-1/end',
        body: undefined,
        headers: {},
        protocol: 'https',
        get: jest.fn().mockReturnValue('api.collabute.ai'),
        ip: '127.0.0.1',
        socket: { remoteAddress: '127.0.0.1' },
      },
      response: {
        status,
        setHeader,
        send,
      },
      requestId: 'req_123',
    } as unknown as ProxyContext;

    const closedSocketError = Object.assign(new TypeError('fetch failed'), {
      cause: {
        code: 'UND_ERR_SOCKET',
        socket: { bytesWritten: 0, bytesRead: 0 },
      },
    });
    const originalFetch = global.fetch;
    const fetchMock = jest
      .fn()
      .mockRejectedValueOnce(closedSocketError)
      .mockResolvedValueOnce({
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        text: jest.fn().mockResolvedValue('{"success":true}'),
      } as unknown as Response);
    global.fetch = fetchMock as unknown as typeof fetch;

    try {
      await service.proxyRequest(context);

      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock).toHaveBeenNthCalledWith(
        2,
        'http://localhost:3001/meetings/meeting-1/end',
        expect.objectContaining({
          method: 'POST',
          redirect: 'manual',
        }),
      );
      expect(status).toHaveBeenCalledWith(200);
      expect(send).toHaveBeenCalledWith('{"success":true}');
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('should fall back to the public Railway URL after repeated private socket closes', async () => {
    mockRouteRegistry.getRouteMatch.mockReturnValue({
      isPublic: false,
      handlerType: 'standard',
      service: 'task',
      backendUrl: 'http://collabute-task-management-service.railway.internal:3004',
      timeout: 30000,
    });

    const setHeader = jest.fn();
    const status = jest.fn().mockReturnThis();
    const send = jest.fn();

    const context = {
      request: {
        method: 'POST',
        path: '/api/external-tasks/task-1/auto-assign',
        url: '/api/external-tasks/task-1/auto-assign',
        body: {},
        headers: {
          'content-length': '999',
          'content-type': 'application/json',
        },
        protocol: 'https',
        get: jest.fn().mockReturnValue('api.collabute.ai'),
        ip: '127.0.0.1',
        socket: { remoteAddress: '127.0.0.1' },
      },
      response: {
        status,
        setHeader,
        send,
      },
      requestId: 'req_123',
    } as unknown as ProxyContext;

    const closedSocketError = Object.assign(new TypeError('fetch failed'), {
      cause: {
        code: 'UND_ERR_SOCKET',
        socket: { bytesWritten: 0, bytesRead: 0 },
      },
    });
    const originalPublicUrl = process.env.RAILWAY_SERVICE_COLLABUTE_TASK_MANAGEMENT_SERVICE_URL;
    process.env.RAILWAY_SERVICE_COLLABUTE_TASK_MANAGEMENT_SERVICE_URL =
      'collabute-task-management-service-prod.up.railway.app';

    const originalFetch = global.fetch;
    const fetchMock = jest
      .fn()
      .mockRejectedValueOnce(closedSocketError)
      .mockRejectedValueOnce(closedSocketError)
      .mockResolvedValueOnce({
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        text: jest.fn().mockResolvedValue('{"suggestions":[]}'),
      } as unknown as Response);
    global.fetch = fetchMock as unknown as typeof fetch;

    try {
      await service.proxyRequest(context);

      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(fetchMock).toHaveBeenNthCalledWith(
        3,
        'https://collabute-task-management-service-prod.up.railway.app/external-tasks/task-1/auto-assign',
        expect.objectContaining({
          method: 'POST',
          redirect: 'manual',
          body: '{}',
          headers: expect.not.objectContaining({
            'content-length': expect.any(String),
          }),
        }),
      );
      expect(status).toHaveBeenCalledWith(200);
      expect(send).toHaveBeenCalledWith('{"suggestions":[]}');
    } finally {
      if (originalPublicUrl === undefined) {
        delete process.env.RAILWAY_SERVICE_COLLABUTE_TASK_MANAGEMENT_SERVICE_URL;
      } else {
        process.env.RAILWAY_SERVICE_COLLABUTE_TASK_MANAGEMENT_SERVICE_URL = originalPublicUrl;
      }
      global.fetch = originalFetch;
    }
  });

  it('should not retry a non-idempotent request after request bytes were written', async () => {
    const setHeader = jest.fn();
    const status = jest.fn().mockReturnThis();
    const json = jest.fn();

    const context = {
      request: {
        method: 'POST',
        path: '/api/meetings/meeting-1/end',
        url: '/api/meetings/meeting-1/end',
        body: undefined,
        headers: {},
        protocol: 'https',
        get: jest.fn().mockReturnValue('api.collabute.ai'),
        ip: '127.0.0.1',
        socket: { remoteAddress: '127.0.0.1' },
      },
      response: {
        status,
        setHeader,
        json,
      },
      requestId: 'req_123',
    } as unknown as ProxyContext;

    const closedSocketError = Object.assign(new TypeError('fetch failed'), {
      cause: {
        code: 'UND_ERR_SOCKET',
        socket: { bytesWritten: 24, bytesRead: 0 },
      },
    });
    const originalFetch = global.fetch;
    const fetchMock = jest.fn().mockRejectedValue(closedSocketError);
    global.fetch = fetchMock as unknown as typeof fetch;

    try {
      await service.proxyRequest(context);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(setHeader).toHaveBeenCalledWith('x-request-id', 'req_123');
      expect(status).toHaveBeenCalledWith(502);
      expect(json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: false,
          error: {
            code: 'BAD_GATEWAY',
            message: 'Failed to connect to backend service',
          },
          requestId: 'req_123',
          path: '/api/meetings/meeting-1/end',
        }),
      );
    } finally {
      global.fetch = originalFetch;
    }
  });
});
