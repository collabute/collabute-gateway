import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@/config/config.service';
import { ROUTE_REGISTRY, type IRouteRegistry } from '@/routing/interfaces/route-registry.interface';
import { Inject } from '@nestjs/common';
import type { IBackendProxy } from '../interfaces/backend-proxy.interface';
import type { ProxyContext } from '../types';

// SSE streaming timeout (5 minutes for long-running AI responses)
const SSE_TIMEOUT = 5 * 60 * 1000;

@Injectable()
export class HttpProxyService implements IBackendProxy {
  private readonly logger = new Logger(HttpProxyService.name);

  constructor(
    private readonly configService: ConfigService,
    @Inject(ROUTE_REGISTRY)
    private readonly routeRegistry: IRouteRegistry,
  ) {}

  async proxyRequest(context: ProxyContext): Promise<void> {
    const {
      request,
      response,
      requestId,
      userId,
      organizationId,
      userEmail,
      userName,
      organizationName,
      userRole,
      userPermissions,
    } = context;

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

    if (userEmail) {
      headers['X-User-Email'] = userEmail;
    }

    if (userName) {
      headers['X-User-Name'] = userName;
    }

    if (organizationName) {
      headers['X-Organization-Name'] = organizationName;
    }

    if (userRole) {
      headers['X-User-Role'] = userRole;
    }

    if (userPermissions) {
      headers['X-User-Permissions'] = userPermissions;
    }

    this.logger.debug(
      `Proxying ${request.method} ${request.url} to ${routeMatch.service} service at ${targetUrl}`,
    );
    this.logger.debug(
      `User context - userId: ${userId}, organizationId: ${organizationId}, role: ${userRole}`,
    );
    this.logger.debug(
      `Headers being sent: X-User-ID=${headers['X-User-ID']}, X-Organization-ID=${headers['X-Organization-ID']}, X-User-Role=${headers['X-User-Role']}`,
    );

    // Use SSE streaming for SSE handler type
    if (routeMatch.handlerType === 'sse') {
      return this.proxySSERequest(context, targetUrl, headers);
    }

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), routeMatch.timeout);

      // Use raw body for webhooks to preserve exact bytes for signature verification
      const requestBody = this.getRequestBody(request, routeMatch.handlerType);

      const proxyResponse = await fetch(targetUrl, {
        method: request.method,
        headers,
        body: this.shouldIncludeBody(request.method) ? requestBody : undefined,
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

  /**
   * Proxy SSE (Server-Sent Events) requests with streaming support
   */
  private async proxySSERequest(
    context: ProxyContext,
    targetUrl: string,
    headers: Record<string, string>,
  ): Promise<void> {
    const { request, response } = context;

    this.logger.debug(`SSE proxy request to ${targetUrl}`);

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), SSE_TIMEOUT);

      const proxyResponse = await fetch(targetUrl, {
        method: request.method,
        headers: {
          ...headers,
          Accept: 'text/event-stream',
        },
        body: this.shouldIncludeBody(request.method) ? JSON.stringify(request.body) : undefined,
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      // Set SSE headers
      response.status(proxyResponse.status);
      response.setHeader('Content-Type', 'text/event-stream');
      response.setHeader('Cache-Control', 'no-cache');
      response.setHeader('Connection', 'keep-alive');
      response.setHeader('X-Accel-Buffering', 'no');

      // Forward rate limit headers if present
      const rateLimitHeader = proxyResponse.headers.get('X-RateLimit-Remaining');
      if (rateLimitHeader) {
        response.setHeader('X-RateLimit-Remaining', rateLimitHeader);
      }

      // Flush headers immediately so client knows connection is streaming
      if (typeof (response as { flushHeaders?: () => void }).flushHeaders === 'function') {
        (response as { flushHeaders: () => void }).flushHeaders();
      }

      // Check if response body exists and is streamable
      if (!proxyResponse.body) {
        this.logger.error('SSE response has no body');
        response.end();
        return;
      }

      // Stream the response
      const reader = proxyResponse.body.getReader();
      const decoder = new TextDecoder();

      // Handle client disconnect
      request.on('close', () => {
        this.logger.debug('SSE client disconnected');
        reader.cancel();
      });

      try {
        while (true) {
          const { done, value } = await reader.read();

          if (done) {
            this.logger.debug('SSE stream completed');
            break;
          }

          const chunk = decoder.decode(value, { stream: true });
          response.write(chunk);

          // Flush the response to ensure immediate delivery
          const resWithFlush = response as typeof response & { flush?: () => void };
          if (typeof resWithFlush.flush === 'function') {
            resWithFlush.flush();
          }
        }
      } catch (streamError) {
        if (streamError instanceof Error && streamError.name !== 'AbortError') {
          this.logger.error(`SSE stream error: ${streamError.message}`);
        }
      } finally {
        response.end();
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        this.logger.error(`SSE request timeout for ${request.url}`);
        response.status(504).json({
          success: false,
          error: {
            code: 'GATEWAY_TIMEOUT',
            message: 'SSE stream timeout',
          },
          timestamp: new Date().toISOString(),
          path: request.url,
        });
      } else {
        this.logger.error(`SSE proxy error for ${request.url}:`, error);
        response.status(502).json({
          success: false,
          error: {
            code: 'BAD_GATEWAY',
            message: 'Failed to connect to backend SSE endpoint',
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

  /**
   * Get request body - use raw body for webhooks, JSON stringify for others
   */
  private getRequestBody(
    request: ProxyContext['request'],
    handlerType?: string,
  ): string | undefined {
    // For webhooks, use raw body to preserve exact bytes for signature verification
    if (handlerType === 'webhook') {
      const rawBody = (request as unknown as { rawBody?: Buffer }).rawBody;
      if (rawBody) {
        return rawBody.toString('utf-8');
      }
    }

    // Default: JSON stringify the parsed body
    return JSON.stringify(request.body);
  }
}
