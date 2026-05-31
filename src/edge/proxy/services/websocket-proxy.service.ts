import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { IncomingMessage } from 'http';
import * as net from 'net';
import { Duplex } from 'stream';
import * as tls from 'tls';
import type { IRouteRegistry } from '@/edge/routing/interfaces/route-registry.interface';
import { ROUTE_REGISTRY } from '@/edge/routing/interfaces/route-registry.interface';
import { ConfigService } from '@/core/config/config.service';
import {
  SESSION_ENRICHER,
  SESSION_VALIDATOR,
  type ISessionEnricher,
  type ISessionValidator,
} from '@/identity/session/interfaces/session-validator.interface';
import type { RequestUser } from '@/identity/session/types';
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

const HOP_BY_HOP_HEADERS = [
  'connection',
  'upgrade',
  'host',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
];

export interface WebSocketProxyContext {
  request: IncomingMessage;
  socket: Duplex;
  head: Buffer;
}

type WebSocketAuthResult =
  | { ok: true; user: RequestUser }
  | {
      ok: false;
      reason:
        | 'missing_token'
        | 'invalid_token'
        | 'user_enrichment_failed'
        | 'missing_active_organization';
    };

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

    const authResult = await this.authenticateRequest(request);
    if (!authResult.ok) {
      this.rejectUpgrade(
        socket,
        401,
        `Unauthorized WebSocket upgrade for ${path}: ${authResult.reason}`,
      );
      return;
    }

    const { user } = authResult;
    // Convert http:// to ws:// or https:// to wss://
    const backendWsUrl = new URL(routeMatch.backendUrl.replace(/^http/, 'ws'));
    const backendHeaders = this.buildBackendHeaders(request, user);
    this.stripIncomingInternalHeaders(request);

    this.logger.log(
      `WebSocket upgrade: ${path} -> ${routeMatch.service} service at ${backendWsUrl.origin}${path}`,
    );

    try {
      this.tunnelUpgrade(request, socket, head, backendWsUrl, backendHeaders, routeMatch.timeout);
    } catch (error) {
      this.logger.error(`Failed to establish WebSocket connection for ${path}:`, error);
      socket.destroy();
    }
  }

  private tunnelUpgrade(
    request: IncomingMessage,
    clientSocket: Duplex,
    head: Buffer,
    backendWsUrl: URL,
    backendHeaders: Record<string, string>,
    timeout: number,
  ): void {
    const path = request.url || '/';
    const connectOptions = {
      host: backendWsUrl.hostname,
      port: this.getTargetPort(backendWsUrl),
    };

    let backendSocket: net.Socket | tls.TLSSocket;
    let connected = false;
    const requestBuffer = Buffer.from(
      this.buildRawUpgradeRequest(request, backendWsUrl, backendHeaders),
      'utf8',
    );

    const onConnect = () => {
      connected = true;
      backendSocket.write(requestBuffer);
      if (head.length > 0) {
        backendSocket.write(head);
      }

      clientSocket.pipe(backendSocket);
      backendSocket.pipe(clientSocket);
      this.logger.log(`WebSocket proxy established for ${path}`);
    };

    backendSocket =
      backendWsUrl.protocol === 'wss:'
        ? tls.connect(
            {
              ...connectOptions,
              servername: backendWsUrl.hostname,
            },
            onConnect,
          )
        : net.connect(connectOptions, onConnect);

    backendSocket.setTimeout(timeout, () => {
      this.logger.warn(`WebSocket backend connection timed out for ${path}`);
      backendSocket.destroy();
      clientSocket.destroy();
    });

    backendSocket.once('error', (error: Error) => {
      this.logger.error(`WebSocket backend tunnel error for ${path}: ${error.message}`, error.stack);
      if (!connected) {
        this.rejectUpgrade(clientSocket, 502, `WebSocket proxy failed for ${path}`);
        return;
      }
      clientSocket.destroy();
    });

    clientSocket.once('error', (error: Error) => {
      this.logger.warn(`WebSocket client tunnel error for ${path}: ${error.message}`);
      backendSocket.destroy();
    });

    clientSocket.once('close', () => {
      backendSocket.destroy();
    });

    backendSocket.once('close', () => {
      if (!this.isSocketDestroyed(clientSocket)) {
        clientSocket.destroy();
      }
    });
  }

  private buildRawUpgradeRequest(
    request: IncomingMessage,
    backendWsUrl: URL,
    backendHeaders: Record<string, string>,
  ): string {
    const path = request.url || '/';
    const headers = this.buildForwardedUpgradeHeaders(request, backendWsUrl, backendHeaders);
    const lines = [`GET ${path} HTTP/${request.httpVersion || '1.1'}`];

    for (const [name, value] of Object.entries(headers)) {
      if (Array.isArray(value)) {
        for (const item of value) {
          lines.push(`${name}: ${item}`);
        }
        continue;
      }

      if (value !== undefined) {
        lines.push(`${name}: ${value}`);
      }
    }

    return `${lines.join('\r\n')}\r\n\r\n`;
  }

  private buildForwardedUpgradeHeaders(
    request: IncomingMessage,
    backendWsUrl: URL,
    backendHeaders: Record<string, string>,
  ): Record<string, string | string[] | undefined> {
    const headers: Record<string, string | string[] | undefined> = {};
    const blockedHeaders = new Set([...HOP_BY_HOP_HEADERS, ...INTERNAL_PROXY_HEADERS]);

    for (const [name, value] of Object.entries(request.headers)) {
      if (blockedHeaders.has(name.toLowerCase())) {
        continue;
      }
      headers[name] = value;
    }

    headers.Host = this.getTargetHostHeader(backendWsUrl);
    headers.Connection = 'Upgrade';
    headers.Upgrade = 'websocket';

    for (const [name, value] of Object.entries(backendHeaders)) {
      headers[name] = value;
    }

    return headers;
  }

  private getTargetPort(backendWsUrl: URL): number {
    if (backendWsUrl.port) {
      return Number(backendWsUrl.port);
    }
    return backendWsUrl.protocol === 'wss:' ? 443 : 80;
  }

  private getTargetHostHeader(backendWsUrl: URL): string {
    const port = this.getTargetPort(backendWsUrl);
    const isDefaultPort =
      (backendWsUrl.protocol === 'ws:' && port === 80) ||
      (backendWsUrl.protocol === 'wss:' && port === 443);

    return isDefaultPort ? backendWsUrl.hostname : `${backendWsUrl.hostname}:${port}`;
  }

  private isSocketDestroyed(socket: Duplex): boolean {
    return Boolean((socket as Duplex & { destroyed?: boolean }).destroyed);
  }

  private async authenticateRequest(request: IncomingMessage): Promise<WebSocketAuthResult> {
    const token = this.extractBearerToken(request) ?? this.extractCookieToken(request);
    if (!token) {
      return { ok: false, reason: 'missing_token' };
    }

    const sessionUser = await this.sessionValidator.validateSession(token);
    if (!sessionUser) {
      return { ok: false, reason: 'invalid_token' };
    }

    const user = await this.sessionEnricher.enrichUser(sessionUser);
    if (!user) {
      return { ok: false, reason: 'user_enrichment_failed' };
    }

    if (!user.activeOrganizationId) {
      return { ok: false, reason: 'missing_active_organization' };
    }

    return { ok: true, user };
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
