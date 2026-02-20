import { Test, TestingModule } from '@nestjs/testing';
import { HttpProxyService } from './http-proxy.service';
import { ConfigService } from '@/config/config.service';
import { ROUTE_REGISTRY } from '@/routing/interfaces/route-registry.interface';
import { RetrievalService } from '@/modules/retrieval/retrieval.service';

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
});
