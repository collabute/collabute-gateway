import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@/config/config.service';
import { ROUTE_REGISTRY, type IRouteRegistry } from '@/routing/interfaces/route-registry.interface';
import { Inject } from '@nestjs/common';
import type { IBackendProxy } from '../interfaces/backend-proxy.interface';
import type { ProxyContext } from '../types';

@Injectable()
export class HttpProxyService implements IBackendProxy {
  private readonly logger = new Logger(HttpProxyService.name);

  constructor(
    private readonly configService: ConfigService,
    @Inject(ROUTE_REGISTRY)
    private readonly routeRegistry: IRouteRegistry,
  ) {}

  async proxyRequest(context: ProxyContext): Promise<void> {
    const { request, response, requestId, userId, organizationId } = context;

    const routeMatch = this.routeRegistry.getRouteMatch(request.path);
    // Strip /api prefix - backend services don't use it
    const backendPath = request.url.replace(/^\/api/, '');
    const targetUrl = `${routeMatch.backendUrl}${backendPath}`;

    const headers: Record<string, string> = {
      ...this.getForwardedHeaders(request),
      'X-Request-ID': requestId,
    };

    if (userId) {
      headers['X-User-ID'] = userId;
    }

    if (organizationId) {
      headers['X-Organization-ID'] = organizationId;
    }

    this.logger.debug(
      `Proxying ${request.method} ${request.url} to ${routeMatch.service} service at ${targetUrl}`,
    );
    this.logger.debug(`User context - userId: ${userId}, organizationId: ${organizationId}`);
    this.logger.debug(
      `Headers being sent: X-User-ID=${headers['X-User-ID']}, X-Organization-ID=${headers['X-Organization-ID']}`,
    );

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), routeMatch.timeout);

      const proxyResponse = await fetch(targetUrl, {
        method: request.method,
        headers,
        body: this.shouldIncludeBody(request.method) ? JSON.stringify(request.body) : undefined,
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      response.status(proxyResponse.status);

      proxyResponse.headers.forEach((value, key) => {
        if (this.shouldForwardResponseHeader(key)) {
          response.setHeader(key, value);
        }
      });

      const responseBody = await proxyResponse.text();
      response.send(responseBody);
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        this.logger.error(`Request timeout for ${request.url}`);
        response.status(504).json({
          success: false,
          error: {
            code: 'GATEWAY_TIMEOUT',
            message: 'Backend service timeout',
          },
          timestamp: new Date().toISOString(),
          path: request.url,
        });
      } else {
        this.logger.error(`Proxy error for ${request.url}:`, error);
        response.status(502).json({
          success: false,
          error: {
            code: 'BAD_GATEWAY',
            message: 'Failed to connect to backend service',
          },
          timestamp: new Date().toISOString(),
          path: request.url,
        });
      }
    }
  }

  private getForwardedHeaders(request: ProxyContext['request']): Record<string, string> {
    const headers: Record<string, string> = {};

    Object.entries(request.headers).forEach(([key, value]) => {
      if (this.shouldForwardHeader(key) && typeof value === 'string') {
        headers[key] = value;
      }
    });

    const protocol = request.protocol;
    const host = request.get('host') || '';

    headers['X-Forwarded-For'] = request.ip || request.socket.remoteAddress || '';
    headers['X-Forwarded-Proto'] = protocol;
    headers['X-Forwarded-Host'] = host;

    return headers;
  }

  private shouldForwardHeader(headerName: string): boolean {
    const lowerName = headerName.toLowerCase();
    const skipHeaders = ['host', 'connection', 'keep-alive', 'transfer-encoding'];
    return !skipHeaders.includes(lowerName);
  }

  private shouldForwardResponseHeader(headerName: string): boolean {
    const lowerName = headerName.toLowerCase();
    const skipHeaders = ['transfer-encoding', 'connection'];
    return !skipHeaders.includes(lowerName);
  }

  private shouldIncludeBody(method: string): boolean {
    return ['POST', 'PUT', 'PATCH'].includes(method.toUpperCase());
  }
}
