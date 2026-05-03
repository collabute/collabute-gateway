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
});
