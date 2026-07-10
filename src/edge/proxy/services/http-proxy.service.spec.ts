import { Test, TestingModule } from '@nestjs/testing';
import { HttpProxyService } from './http-proxy.service';
import { ConfigService } from '@/core/config/config.service';
import { ROUTE_REGISTRY } from '@/edge/routing/interfaces/route-registry.interface';
import { RetrievalService } from '@/intelligence/retrieval/retrieval.service';
import type { ProxyContext } from '../types';
import type { Request, Response } from 'express';

describe('HttpProxyService', () => {
  let service: HttpProxyService;
  let mockRouteRegistry: {
    getRouteMatch: jest.Mock;
  };
  let fetchMock: jest.Mock;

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

    const mockConfigService = {
      get: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        HttpProxyService,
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
    jest.resetAllMocks();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('should have route registry available', () => {
    expect(service).toBeDefined();
    expect(mockRouteRegistry.getRouteMatch).toBeDefined();
  });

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
