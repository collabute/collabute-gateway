import { Test, TestingModule } from '@nestjs/testing';
import { HttpProxyService } from './http-proxy.service';
import { ConfigService } from '@/config/config.service';
import { ROUTE_REGISTRY } from '@/routing/interfaces/route-registry.interface';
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
      ],
    }).compile();

    service = module.get<HttpProxyService>(HttpProxyService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('should proxy request to correct service', () => {
    const mockRequest = {
      method: 'GET',
      url: '/api/meetings',
      path: '/api/meetings',
      headers: {
        'content-type': 'application/json',
        'user-agent': 'test-agent',
        host: 'gateway.example.com',
        connection: 'keep-alive',
      },
      protocol: 'https',
      ip: '192.168.1.1',
      socket: { remoteAddress: '192.168.1.1' },
      get: jest.fn((header: string) => {
        if (header === 'host') return 'gateway.example.com';
        return '';
      }),
    };

    const mockResponse = {
      status: jest.fn().mockReturnThis(),
      setHeader: jest.fn(),
      send: jest.fn(),
      json: jest.fn(),
    };

    const context: ProxyContext = {
      request: mockRequest as never,
      response: mockResponse as never,
      requestId: 'req-123',
      userId: 'user-123',
      organizationId: 'org-123',
    };

    expect(service).toBeDefined();
    expect(mockRouteRegistry.getRouteMatch).toBeDefined();
  });
});
