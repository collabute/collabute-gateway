import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { IncomingMessage } from 'http';
import { Duplex } from 'stream';
import WebSocket from 'ws';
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
    const targetUrl = `${backendWsUrl}${path}`;

    this.logger.log(`WebSocket upgrade: ${path} -> ${routeMatch.service} service at ${targetUrl}`);

    try {
      // Create WebSocket connection to backend
      const ws = new WebSocket(targetUrl, {
        headers: this.buildBackendHeaders(request, user),
      });

      // Handle backend connection errors
      ws.on('error', (error: Error) => {
        this.logger.error(`WebSocket backend error for ${path}:`, error);
        socket.destroy();
      });

      const pendingBackendMessages: WebSocket.Data[] = [];
      let clientWs: WebSocket | null = null;

      ws.on('message', (data: WebSocket.Data) => {
        if (clientWs?.readyState === WebSocket.OPEN) {
          clientWs.send(data);
          return;
        }

        pendingBackendMessages.push(data);
      });

      // Wait for backend connection to open
      ws.on('open', () => {
        this.logger.debug(`WebSocket backend connection established for ${path}`);

        // Create client WebSocket
        const wss = new WebSocket.Server({ noServer: true });

        wss.handleUpgrade(request, socket, head, (upgradedClientWs) => {
          clientWs = upgradedClientWs;

          // Forward messages from client to backend
          upgradedClientWs.on('message', (data: WebSocket.Data) => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(data);
            }
          });

          while (pendingBackendMessages.length > 0) {
            const data = pendingBackendMessages.shift();
            if (data === undefined) break;
            if (upgradedClientWs.readyState !== WebSocket.OPEN) break;
            upgradedClientWs.send(data);
          }

          // Handle client disconnect
          upgradedClientWs.on('close', (code: number, reason: Buffer) => {
            this.logger.debug(
              `Client WebSocket closed for ${path}: ${code} - ${reason.toString()}`,
            );
            ws.close();
          });

          // Handle backend disconnect
          ws.on('close', (code: number, reason: Buffer) => {
            this.logger.debug(
              `Backend WebSocket closed for ${path}: ${code} - ${reason.toString()}`,
            );
            upgradedClientWs.close();
          });

          // Handle errors
          upgradedClientWs.on('error', (error: Error) => {
            this.logger.error(`Client WebSocket error for ${path}:`, error);
            ws.close();
          });

          this.logger.log(`WebSocket proxy established for ${path}`);
        });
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

  private rejectUpgrade(socket: Duplex, statusCode: number, message: string): void {
    this.logger.warn(message);
    socket.write(
      `HTTP/1.1 ${statusCode} ${statusCode === 401 ? 'Unauthorized' : 'Not Found'}\r\nConnection: close\r\n\r\n`,
    );
    socket.destroy();
  }
}
