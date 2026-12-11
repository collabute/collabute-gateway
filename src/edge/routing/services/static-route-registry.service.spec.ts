import { NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import type { Request, Response } from 'express';
import { StaticRouteRegistryService } from './static-route-registry.service';
import { ConfigService } from '@/core/config/config.service';
import type { EntitlementService } from '@/commerce/billing/entitlement.service';
import { GatewayController } from '@/edge/gateway/gateway.controller';
import type { IBackendProxy } from '@/edge/proxy/interfaces/backend-proxy.interface';
import * as routesConfig from '../config/routes.json';

describe('StaticRouteRegistryService', () => {
  let service: StaticRouteRegistryService;

  beforeEach(async () => {
    const mockConfigService = {
      get: jest.fn((key: string) => {
        if (key === 'MEETING_SERVICE_URL') return 'http://localhost:3001';
        return undefined;
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        StaticRouteRegistryService,
        {
          provide: ConfigService,
          useValue: mockConfigService,
        },
      ],
    }).compile();

    service = module.get<StaticRouteRegistryService>(StaticRouteRegistryService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('isPublicRoute', () => {
    it('should return true for public routes', () => {
      expect(service.isPublicRoute('/')).toBe(true);
      expect(service.isPublicRoute('/health')).toBe(true);
      expect(service.isPublicRoute('/healthz')).toBe(true);
      expect(service.isPublicRoute('/gateway-health')).toBe(true);
      expect(service.isPublicRoute('/api/auth/login')).toBe(true);
      expect(service.isPublicRoute('/api/auth/callback')).toBe(true);
      expect(service.isPublicRoute('/api/calendar/webhooks/google')).toBe(true);
    });

    it('should return false for protected routes', () => {
      expect(service.isPublicRoute('/api/meetings')).toBe(false);
      expect(service.isPublicRoute('/api/tasks')).toBe(false);
      expect(service.isPublicRoute('/api/users')).toBe(false);
      expect(service.isPublicRoute('/api/capture/webhooks/recall')).toBe(false);
    });

    it('should match wildcard patterns', () => {
      expect(service.isPublicRoute('/api/auth/login')).toBe(true);
      expect(service.isPublicRoute('/api/auth/anything')).toBe(false);
    });
  });

  describe('getRouteMatch', () => {
    it('routes only the desktop speaker-session capture path, never the retired bot API', () => {
      const patterns = routesConfig.routes.map((route) => route.pattern);
      expect(patterns).toContain('/api/meeting-capture/browser/speaker-sessions*');
      expect(patterns).not.toContain('/api/meeting-capture*');
      expect(patterns).not.toContain('/api/capture/webhooks/recall');
      expect(routesConfig.publicRoutes).not.toContain('/api/capture/webhooks/recall');
      expect(routesConfig.specialHandlers).not.toHaveProperty('/api/capture/webhooks/recall');
      expect(routesConfig.publicRoutes.some((route) => route.includes('meeting-capture'))).toBe(
        false,
      );
    });

    it('should return public standard route match', () => {
      const match = service.getRouteMatch('/health');
      expect(match.isPublic).toBe(true);
      expect(match.handlerType).toBe('standard');
      expect(match.backendUrl).toBeDefined();
      expect(match.timeout).toBeDefined();
      expect(match.service).toBeDefined();
    });

    it('should return protected standard route match for meeting service', () => {
      const match = service.getRouteMatch('/api/meetings');
      expect(match.isPublic).toBe(false);
      expect(match.handlerType).toBe('standard');
      expect(match.service).toBe('meeting');
      expect(match.backendUrl).toBe('http://localhost:3001');
      expect(match.timeout).toBe(30000);
    });

    it('keeps authenticated share content on a protected meeting route', () => {
      const match = service.getRouteMatch('/api/shared-meetings/abcdefghijklmnopqrstu');
      expect(match.isPublic).toBe(false);
      expect(match.service).toBe('meeting');
    });

    it.each([
      '/api/meeting-capture/browser/speaker-sessions/resolve',
      '/api/meeting-capture/browser/speaker-sessions/session-1/bind',
    ])('routes protected desktop speaker-session path %s as a standard meeting route', (path) => {
      const match = service.getRouteMatch(path);
      expect(service.isPublicRoute(path)).toBe(false);
      expect(match).toMatchObject({
        isPublic: false,
        handlerType: 'standard',
        service: 'meeting',
        backendUrl: 'http://localhost:3001',
        timeout: 30000,
      });
    });

    it('routes nothing to the retired task and communication services', () => {
      expect(Object.keys(routesConfig.services)).toEqual(['meeting']);
      expect(routesConfig.routes.every((route) => route.service === 'meeting')).toBe(true);
      for (const retired of [
        '/api/slack/events',
        '/api/teams/webhook',
        '/api/webhooks/linear',
        '/api/chat/agent-stream',
      ]) {
        expect(routesConfig.publicRoutes).not.toContain(retired);
        expect(routesConfig.specialHandlers).not.toHaveProperty(retired);
      }
    });

    it.each([
      ['GET', '/api/tasks'],
      ['GET', '/api/suggestions'],
      ['GET', '/api/external-tasks'],
      ['POST', '/api/webhooks/linear'],
      ['POST', '/api/webhooks/jira'],
      ['GET', '/api/slack'],
      ['POST', '/api/teams/webhook'],
      ['POST', '/slack/events'],
      ['GET', '/api/notifications'],
      ['GET', '/ws/notifications'],
      ['GET', '/api/imessage/status'],
      ['POST', '/api/imessage/setup-code'],
      ['GET', '/api/imessage'],
      ['POST', '/api/imessage/unknown/subpath'],
    ])('never forwards retired-service request %s %s to a backend', async (method, path) => {
      // Unmatched paths default to the meeting service, so the catch-all must
      // refuse the retired prefixes itself.
      const match = service.getRouteMatch(path);
      expect(match.isPublic).toBe(false);
      expect(match.service).toBe('meeting');

      const backendProxy = { proxyRequest: jest.fn() };
      const entitlementService = { getEntitlement: jest.fn() };
      const controller = new GatewayController(
        backendProxy as unknown as IBackendProxy,
        entitlementService as unknown as EntitlementService,
        { get: jest.fn() } as unknown as ConfigService,
      );
      const request = {
        headers: {},
        method,
        path,
        user: { id: 'user_1', activeOrganizationId: 'org_1' },
      } as unknown as Request;

      await expect(
        controller.handleRequest(request, { statusCode: 200 } as Response),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(backendProxy.proxyRequest).not.toHaveBeenCalled();
      expect(entitlementService.getEntitlement).not.toHaveBeenCalled();
    });

    it('should return websocket handler type for meeting service', () => {
      const match = service.getRouteMatch('/ws/meetings/123');
      expect(match.handlerType).toBe('websocket');
      expect(match.service).toBe('meeting');
    });

    it('should route Socket.IO upgrade paths to the meeting websocket proxy', () => {
      const match = service.getRouteMatch('/socket.io/?EIO=4&transport=websocket');
      expect(match.handlerType).toBe('websocket');
      expect(match.service).toBe('meeting');
    });

    it('should return webhook handler type for /api/inngest (proxied to meeting-service)', () => {
      // `/api/inngest` is a public webhook target for meeting-service's
      // Inngest app. Backend services are private (internal network only),
      // so the gateway's public URL is the only reachable endpoint -- this
      // `specialHandlers` entry proxies it through (raw-body, no auth
      // required) rather than serving it locally. The gateway's own
      // Inngest app is served separately at `/api/inngest-gateway` via
      // `InngestController` so the two never collide.
      const match = service.getRouteMatch('/api/inngest');
      expect(match.isPublic).toBe(true);
      expect(match.handlerType).toBe('webhook');
      expect(match.service).toBe('meeting');
    });

    it('should treat Google Calendar webhook as a public standard route to meeting service', () => {
      const match = service.getRouteMatch('/api/calendar/webhooks/google');
      expect(match.isPublic).toBe(true);
      expect(match.handlerType).toBe('standard');
      expect(match.service).toBe('meeting');
      expect(match.backendUrl).toBe('http://localhost:3001');
    });

    it('should return file-upload handler type for pattern match', () => {
      const match = service.getRouteMatch('/api/audio/meetings/123/chunks');
      expect(match.handlerType).toBe('file-upload');
      expect(match.service).toBe('meeting');
    });

    it('should recognize the meeting-service audio controller route as a file upload', () => {
      const match = service.getRouteMatch('/api/meetings/123/audio/chunks');
      expect(match.handlerType).toBe('file-upload');
      expect(match.service).toBe('meeting');
    });
  });

  describe('getBackendUrl', () => {
    it('should return default meeting service URL (deprecated)', () => {
      expect(service.getBackendUrl()).toBe('http://localhost:3001');
    });
  });

  describe('getBackendTimeout', () => {
    it('should return default meeting service timeout (deprecated)', () => {
      expect(service.getBackendTimeout()).toBe(30000);
    });
  });
});
