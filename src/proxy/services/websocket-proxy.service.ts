import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { ClientRequest, IncomingMessage } from 'http';
import httpProxy = require('http-proxy');
import { Duplex } from 'stream';
import type { IRouteRegistry } from '@/routing/interfaces/route-registry.interface';
import { ROUTE_REGISTRY } from '@/routing/interfaces/route-registry.interface';
import { ConfigService } from '@/config/config.service';
import {
  SESSION_ENRICHER,
  SESSION_VALIDATOR,
  type ISessionEnricher,
  type ISessionValidator,
} from '@/session/interfaces/session-validator.interface';
import type { RequestUser } from '@/session/types';
import {
  INTERNAL_CONTEXT_HEADER,
  INTERNAL_CONTEXT_TTL_MS,
  signInternalContext,
} from '../internal-context';

const INTERNAL_PROXY_HEADERS = [
  'x-user-id',
  'x-organization-id',
  'x-user-email',
  'x-user-name',
  'x-user-role',
  'x-user-permissions',
  'x-request-id',
  'x-forwarded-for',
  'x-forwarded-proto',
  INTERNAL_CONTEXT_HEADER,
];

export interface WebSocketProxyContext {
  request: IncomingMessage;
  socket: Duplex;
  head: Buffer;
}

@Injectable()
export class WebSocketProxyService {
  private readonly logger = new Logger(WebSocketProxyService.name);

  constructor(
    @Inject(ROUTE_REGISTRY)
    private readonly routeRegistry: IRouteRegistry,
    private readonly configService: ConfigService,
    @Inject(SESSION_VALIDATOR)
    private readonly sessionValidator: ISessionValidator,
    @Inject(SESSION_ENRICHER)
    private readonly sessionEnricher: ISessionEnricher,
  ) {}

  async proxyWebSocket(context: WebSocketProxyContext): Promise<void> {
    const { request, socket, head } = context;
    const path = request.url || '/';

    const routeMatch = this.routeRegistry.getRouteMatch(path);

    if (routeMatch.handlerType !== 'websocket') {
      this.rejectUpgrade(socket, 404, `Route ${path} is not configured for WebSocket`);
      return;
    }

    const user = await this.authenticateRequest(request);
    if (!user?.activeOrganizationId) {
      this.rejectUpgrade(socket, 401, `Unauthorized WebSocket upgrade for ${path}`);
      return;
    }

    // Convert http:// to ws:// or https:// to wss://
    const backendWsUrl = routeMatch.backendUrl.replace(/^http/, 'ws');
    const backendHeaders = this.buildBackendHeaders(request, user);
    this.stripIncomingInternalHeaders(request);

    this.logger.log(
      `WebSocket upgrade: ${path} -> ${routeMatch.service} service at ${backendWsUrl}${path}`,
    );

    try {
      const proxy = httpProxy.createProxyServer({
        target: backendWsUrl,
        ws: true,
        changeOrigin: true,
        xfwd: true,
        proxyTimeout: routeMatch.timeout,
        timeout: routeMatch.timeout,
      });

      proxy.once('proxyReqWs', (proxyReq) => {
        this.applyBackendHeaders(proxyReq, backendHeaders);
      });

      proxy.once('open', () => {
        this.logger.log(`WebSocket proxy established for ${path}`);
      });

      proxy.once('close', () => {
        proxy.close();
      });

      proxy.once('error', (error: Error) => {
        this.logger.error(`WebSocket proxy error for ${path}: ${error.message}`, error.stack);
        this.rejectUpgrade(socket, 502, `WebSocket proxy failed for ${path}`);
      });

      proxy.ws(request, socket, head, {
        target: backendWsUrl,
        ws: true,
        changeOrigin: true,
        xfwd: true,
        headers: backendHeaders,
        proxyTimeout: routeMatch.timeout,
        timeout: routeMatch.timeout,
      });
    } catch (error) {
      this.logger.error(`Failed to establish WebSocket connection for ${path}:`, error);
      socket.destroy();
    }
  }

  private async authenticateRequest(request: IncomingMessage): Promise<RequestUser | null> {
    const token = this.extractBearerToken(request) ?? this.extractCookieToken(request);
    if (!token) {
      return null;
    }

    const sessionUser = await this.sessionValidator.validateSession(token);
    if (!sessionUser) {
      return null;
    }

    return this.sessionEnricher.enrichUser(sessionUser);
  }

  private extractBearerToken(request: IncomingMessage): string | undefined {
    const authHeader = request.headers.authorization;
    if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
      return authHeader.slice(7);
    }
    return undefined;
  }

  private extractCookieToken(request: IncomingMessage): string | undefined {
    const cookieHeader = request.headers.cookie;
    if (typeof cookieHeader !== 'string') {
      return undefined;
    }

    for (const part of cookieHeader.split(';')) {
      const [rawName, ...rawValueParts] = part.trim().split('=');
      if (rawName !== 'wos-session') continue;
      const rawValue = rawValueParts.join('=');
      if (!rawValue) return undefined;
      try {
        return decodeURIComponent(rawValue);
      } catch {
        return rawValue;
      }
    }

    return undefined;
  }

  private buildBackendHeaders(request: IncomingMessage, user: RequestUser): Record<string, string> {
    const requestId = this.getRequestId(request);
    const organizationId = user.activeOrganizationId;
    const now = Date.now();
    const secret = this.configService.get('INTERNAL_SERVICE_KEY');

    if (!secret || !organizationId) {
      throw new Error('INTERNAL_SERVICE_KEY and active organization are required for WebSocket proxying');
    }

    return {
      'X-User-ID': user.id,
      'X-Organization-ID': organizationId,
      'X-User-Email': user.email,
      'X-User-Name': user.name ?? '',
      'X-User-Role': user.membership?.role ?? '',
      'X-User-Permissions': user.permissions.join(','),
      'X-Request-ID': requestId,
      [INTERNAL_CONTEXT_HEADER]: signInternalContext(
        {
          userId: user.id,
          organizationId,
          userEmail: user.email,
          userName: user.name,
          userRole: user.membership?.role,
          userPermissions: user.permissions.join(','),
          requestId,
          iat: now,
          exp: now + INTERNAL_CONTEXT_TTL_MS,
        },
        secret,
      ),
      'X-Forwarded-For': request.socket.remoteAddress || '',
      'X-Forwarded-Proto': 'ws',
    };
  }

  private getRequestId(request: IncomingMessage): string {
    const requestIdHeader = request.headers['x-request-id'];
    if (typeof requestIdHeader === 'string' && requestIdHeader.length > 0) {
      return requestIdHeader;
    }
    if (Array.isArray(requestIdHeader) && requestIdHeader[0]) {
      return requestIdHeader[0];
    }
    return randomUUID();
  }

  private stripIncomingInternalHeaders(request: IncomingMessage): void {
    for (const header of INTERNAL_PROXY_HEADERS) {
      delete request.headers[header];
    }
  }

  private applyBackendHeaders(proxyReq: ClientRequest, headers: Record<string, string>): void {
    for (const header of INTERNAL_PROXY_HEADERS) {
      proxyReq.removeHeader(header);
    }

    for (const [name, value] of Object.entries(headers)) {
      proxyReq.setHeader(name, value);
    }
  }

  private rejectUpgrade(socket: Duplex, statusCode: number, message: string): void {
    this.logger.warn(message);
    socket.write(
      `HTTP/1.1 ${statusCode} ${this.getStatusText(statusCode)}\r\nConnection: close\r\n\r\n`,
    );
    socket.destroy();
  }

  private getStatusText(statusCode: number): string {
    if (statusCode === 401) return 'Unauthorized';
    if (statusCode === 502) return 'Bad Gateway';
    return 'Not Found';
  }
}
