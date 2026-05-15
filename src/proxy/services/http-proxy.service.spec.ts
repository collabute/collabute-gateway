import { Test, TestingModule } from '@nestjs/testing';
import { HttpProxyService } from './http-proxy.service';
import { ConfigService } from '@/config/config.service';
import { ROUTE_REGISTRY } from '@/routing/interfaces/route-registry.interface';
import { RetrievalService } from '@/modules/retrieval/retrieval.service';
import type { ProxyContext } from '../types';

describe('HttpProxyService', () => {
  let service: HttpProxyService;
  let mockRouteRegistry: {
    getRouteMatch: jest.Mock;
  };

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
