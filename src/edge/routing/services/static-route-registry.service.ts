import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@/core/config/config.service';
import * as routesConfig from '../config/routes.json';
import type { IRouteRegistry } from '../interfaces/route-registry.interface';
import type { RouteConfig, RouteMatch, ServiceName } from '../types';

@Injectable()
export class StaticRouteRegistryService implements IRouteRegistry {
  private readonly logger = new Logger(StaticRouteRegistryService.name);
  private readonly config: RouteConfig;
  private readonly serviceUrls: Record<ServiceName, string>;

  constructor(private readonly configService: ConfigService) {
    this.config = routesConfig as RouteConfig;

    // Override service URLs from environment variables (for Docker networking)
    this.serviceUrls = {
      meeting:
        this.configService.get('MEETING_SERVICE_URL') ?? this.config.services.meeting.baseUrl,
      task: this.configService.get('TASK_SERVICE_URL') ?? this.config.services.task.baseUrl,
      communication:
        this.configService.get('COMMUNICATION_SERVICE_URL') ??
        this.config.services.communication.baseUrl,
    };

    this.logger.log(
      `Route registry initialized with ${this.config.publicRoutes.length} public routes`,
    );
    this.logger.log(
      `Services configured: meeting=${this.serviceUrls.meeting}, task=${this.serviceUrls.task}, communication=${this.serviceUrls.communication}`,
    );
  }

  isPublicRoute(path: string): boolean {
    return this.config.publicRoutes.some((route) => {
      if (route.endsWith('*')) {
        const prefix = route.slice(0, -1);
        return path.startsWith(prefix);
      }
      return path === route;
    });
  }

  getRouteMatch(path: string): RouteMatch {
    const isPublic = this.isPublicRoute(path);

    // Find matching route configuration
    const routeConfig = this.config.routes.find((route) =>
      this.matchesPattern(path, route.pattern),
    );

    if (!routeConfig) {
      // Default to meeting service if no match found
      this.logger.warn(`No route match found for ${path}, defaulting to meeting service`);
      return {
        isPublic,
        handlerType: this.getHandlerType(path),
        service: 'meeting',
        backendUrl: this.serviceUrls.meeting,
        timeout: this.config.services.meeting.timeout,
      };
    }

    const serviceConfig = this.config.services[routeConfig.service];
    const handlerType = routeConfig.handlerType || this.getHandlerType(path);

    return {
      isPublic,
      handlerType,
      service: routeConfig.service,
      backendUrl: this.serviceUrls[routeConfig.service],
      timeout: serviceConfig.timeout,
    };
  }

  getBackendUrl(): string {
    // Deprecated - use getRouteMatch instead
    return this.serviceUrls.meeting;
  }

  getBackendTimeout(): number {
    // Deprecated - use getRouteMatch instead
    return this.config.services.meeting.timeout;
  }

  private getHandlerType(
    path: string,
  ): 'standard' | 'websocket' | 'webhook' | 'file-upload' | 'sse' {
    for (const [pattern, type] of Object.entries(this.config.specialHandlers)) {
      if (this.matchesPattern(path, pattern)) {
        return type as 'websocket' | 'webhook' | 'file-upload' | 'sse';
      }
    }
    return 'standard';
  }

  private matchesPattern(path: string, pattern: string): boolean {
    if (pattern === path) {
      return true;
    }

    if (pattern.includes('*')) {
      const regex = new RegExp('^' + pattern.replace(/\*/g, '.*') + '$');
      return regex.test(path);
    }

    return false;
  }
}
