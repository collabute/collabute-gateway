import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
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
  buildCaptureContextBinding,
  signInternalContext,
} from '../internal-context';
import { CaptureSessionProvenanceService } from '@/identity/session/services/capture-session-provenance.service';
import { BrowserCompanionService } from '@/product/browser-companion/browser-companion.service';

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
  'x-capture-surface',
  'x-capture-client-session-id',
  'x-capture-installation-id',
  'x-capture-installation-id-sha256',
  'x-capture-provenance-version',
  'x-capture-provenance-expires-at',
  'x-capture-binding',
  'x-collabute-internal-context-v2',
  'x-collabute-capture-context',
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
const NODE_MAX_TIMER_MS = 2_147_483_647;
/** Query parameter Flow in Chrome connects with (a one-time socket ticket). */
const COMPANION_TICKET_PARAM = 'companionTicket';
/** How often a Flow in Chrome socket checks its installation is still connected. */
const COMPANION_REVALIDATE_MS = 60_000;
/**
 * TLS groups for the backend WebSocket client.
 * Node's `ecdhCurve` option sets the TLS 1.3 supported groups. The hybrid is
 * first, so its key share is offered; X25519, P-256, and P-384 stay as fallbacks.
 */
export const WEBSOCKET_TLS_GROUPS = 'X25519MLKEM768:X25519:P-256:P-384';

export interface WebSocketProxyContext {
  request: IncomingMessage;
  socket: Duplex;
  head: Buffer;
}

interface BrowserExtensionSocket {
  installationId: string;
  credentialSha256: string;
}

type WebSocketAuthResult =
  | { ok: true; user: RequestUser; token: string; extension?: BrowserExtensionSocket }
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
    @Optional() private readonly captureProvenance?: CaptureSessionProvenanceService,
    @Optional() private readonly browserCompanion?: BrowserCompanionService,
  ) {}

  async proxyWebSocket(context: WebSocketProxyContext): Promise<void> {
    const { request, socket, head } = context;
    const path = request.url || '/';
    const safePath = this.safePath(path);

    const routeMatch = this.routeRegistry.getRouteMatch(path);

    if (routeMatch.handlerType !== 'websocket') {
      this.rejectUpgrade(socket, 404, `Route ${safePath} is not configured for WebSocket`);
      return;
    }

    const authResult = await this.authenticateRequest(request);
    if (!authResult.ok) {
      this.rejectUpgrade(
        socket,
        401,
        `Unauthorized WebSocket upgrade for ${safePath}: ${authResult.reason}`,
      );
      return;
    }

    const { user, token, extension } = authResult;
    // Convert http:// to ws:// or https:// to wss://
    const backendWsUrl = new URL(routeMatch.backendUrl.replace(/^http/, 'ws'));
    const backendHeaders = this.buildBackendHeaders(
      request,
      user,
      routeMatch.service,
      extension,
    );
    this.stripIncomingInternalHeaders(request);

    this.logger.log(
      `WebSocket upgrade: ${safePath} -> ${routeMatch.service} service at ${backendWsUrl.origin}${safePath}`,
    );

    try {
      this.tunnelUpgrade(request, socket, head, backendWsUrl, backendHeaders, routeMatch.timeout);
      if (extension) this.scheduleExtensionRevalidation(socket, extension);
      else this.scheduleTrustedCaptureRevalidation(socket, token, user);
    } catch (error) {
      this.logger.error(`Failed to establish WebSocket connection for ${safePath}:`, error);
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
    const safePath = this.safePath(path);
    const connectOptions = {
      host: backendWsUrl.hostname,
      port: this.getTargetPort(backendWsUrl),
    };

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
      this.logger.log(`WebSocket proxy established for ${safePath}`);
    };

    const backendSocket: net.Socket | tls.TLSSocket =
      backendWsUrl.protocol === 'wss:'
        ? tls.connect(
            {
              ...connectOptions,
              servername: backendWsUrl.hostname,
              ecdhCurve: WEBSOCKET_TLS_GROUPS,
            },
            onConnect,
          )
        : net.connect(connectOptions, onConnect);

    backendSocket.setTimeout(timeout, () => {
      this.logger.warn(`WebSocket backend connection timed out for ${safePath}`);
      backendSocket.destroy();
      clientSocket.destroy();
    });

    backendSocket.once('error', (error: Error) => {
      this.logger.error(
        `WebSocket backend tunnel error for ${safePath}: ${error.message}`,
        error.stack,
      );
      if (!connected) {
        this.rejectUpgrade(clientSocket, 502, `WebSocket proxy failed for ${safePath}`);
        return;
      }
      clientSocket.destroy();
    });

    clientSocket.once('error', (error: Error) => {
      this.logger.warn(`WebSocket client tunnel error for ${safePath}: ${error.message}`);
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
    const ticket = this.extractCompanionTicket(request);
    if (ticket) return this.authenticateExtension(ticket);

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

    if (this.captureProvenance) {
      user.captureSession = await this.captureProvenance.resolveForUser(
        sessionUser.verifiedSession,
        user,
      );
    }

    user.verifiedSessionExpiresAt = sessionUser.verifiedSession?.expiresAt;
    return { ok: true, user, token };
  }

  /** Flow in Chrome: a one-time ticket from POST /api/browser-companion/agent/socket-ticket. */
  private async authenticateExtension(ticket: string): Promise<WebSocketAuthResult> {
    const actor = await this.browserCompanion?.redeemAgentSocketTicket(ticket);
    if (!actor) return { ok: false, reason: 'invalid_token' };
    if (!actor.user.activeOrganizationId) {
      return { ok: false, reason: 'missing_active_organization' };
    }
    return {
      ok: true,
      user: actor.user,
      token: '',
      extension: {
        installationId: actor.installationId,
        credentialSha256: actor.credentialSha256,
      },
    };
  }

  private extractCompanionTicket(request: IncomingMessage): string | undefined {
    try {
      const value = new URL(request.url || '/', 'http://gateway').searchParams.get(
        COMPANION_TICKET_PARAM,
      );
      return value || undefined;
    } catch {
      return undefined;
    }
  }

  /** Closes a Flow in Chrome socket once its installation is disconnected. */
  private scheduleExtensionRevalidation(socket: Duplex, extension: BrowserExtensionSocket): void {
    const close = () => {
      if (!this.isSocketDestroyed(socket)) socket.destroy();
    };
    const interval = setInterval(() => {
      void (async () => {
        const live = await this.browserCompanion?.isAgentInstallationLive(
          extension.installationId,
          extension.credentialSha256,
        );
        if (!live) close();
      })().catch(() => {
        // A failed check (database blip) keeps the socket; the next one decides.
      });
    }, COMPANION_REVALIDATE_MS);
    interval.unref?.();
    socket.once('close', () => clearInterval(interval));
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

  private buildBackendHeaders(
    request: IncomingMessage,
    user: RequestUser,
    audience = 'meeting',
    extension?: BrowserExtensionSocket,
  ): Record<string, string> {
    const requestId = this.getRequestId(request);
    const organizationId = user.activeOrganizationId;
    const now = Date.now();
    const secret = this.configService.get('INTERNAL_SERVICE_KEY');

    if (!secret || !organizationId) {
      throw new Error(
        'INTERNAL_SERVICE_KEY and active organization are required for WebSocket proxying',
      );
    }

    const capture = user.captureSession;
    const captureBinding =
      capture?.clientSessionId && capture.membershipId && capture.version !== null
        ? buildCaptureContextBinding({
            userId: user.id,
            organizationId,
            membershipId: capture.membershipId,
            clientSessionId: capture.clientSessionId,
            version: capture.version,
          })
        : undefined;
    const expiryCandidates = [
      now + INTERNAL_CONTEXT_TTL_MS,
      user.verifiedSessionExpiresAt?.getTime(),
      capture?.expiresAt?.getTime(),
    ].filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
    const expiresAt = Math.min(...expiryCandidates);
    const normalizedPath = (
      new URL(request.url || '/', 'http://gateway').pathname.replace(/^\/api/, '') || '/'
    ).replace(/\/{2,}/g, '/');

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
          version: 2,
          audience,
          method: 'GET',
          path: normalizedPath,
          jti: randomUUID(),
          userId: user.id,
          organizationId,
          userEmail: user.email,
          userName: user.name,
          userRole: user.membership?.role,
          userPermissions: user.permissions.join(','),
          captureSurface: capture?.surface ?? 'LEGACY',
          captureClientSessionId: capture?.clientSessionId ?? undefined,
          captureInstallationIdSha256: capture?.installationIdSha256 ?? undefined,
          captureMembershipId: capture?.membershipId ?? undefined,
          captureProvenanceVersion: capture?.version ?? undefined,
          captureProvenanceExpiresAt: capture?.expiresAt?.getTime(),
          captureBinding,
          ...(extension
            ? { clientSurface: 'browser-extension' as const, browserInstallationId: extension.installationId }
            : {}),
          requestId,
          iat: now,
          exp: expiresAt,
        },
        secret,
      ),
      'X-Forwarded-For': request.socket.remoteAddress || '',
      'X-Forwarded-Proto': 'ws',
    };
  }

  private scheduleTrustedCaptureRevalidation(
    socket: Duplex,
    token: string,
    initialUser: RequestUser,
  ): void {
    const initial = initialUser.captureSession;
    if (!initial || initial.surface === 'LEGACY' || !initial.clientSessionId) return;

    const hardExpiry = Math.min(
      initialUser.verifiedSessionExpiresAt?.getTime() ?? Number.POSITIVE_INFINITY,
      initial.expiresAt?.getTime() ?? Number.POSITIVE_INFINITY,
    );
    const close = () => {
      if (!this.isSocketDestroyed(socket)) socket.destroy();
    };
    const expiryDelay = hardExpiry - Date.now();
    const expiryTimer =
      Number.isFinite(hardExpiry) && expiryDelay <= NODE_MAX_TIMER_MS
        ? setTimeout(close, Math.max(0, expiryDelay))
        : undefined;
    expiryTimer?.unref?.();

    const interval = setInterval(() => {
      void (async () => {
        const sessionUser = await this.sessionValidator.validateSession(token);
        if (!sessionUser) return close();
        const user = await this.sessionEnricher.enrichUser(sessionUser);
        if (!user?.activeOrganizationId || !user.membership) return close();
        const capture = this.captureProvenance
          ? await this.captureProvenance.resolveForUser(sessionUser.verifiedSession, user)
          : user.captureSession;
        if (
          !capture ||
          capture.surface === 'LEGACY' ||
          capture.clientSessionId !== initial.clientSessionId ||
          capture.version !== initial.version
        ) {
          close();
        }
      })().catch(close);
    }, 15_000);
    interval.unref?.();
    socket.once('close', () => {
      clearInterval(interval);
      if (expiryTimer) clearTimeout(expiryTimer);
    });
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

  private safePath(path: string): string {
    try {
      return new URL(path, 'http://gateway').pathname;
    } catch {
      return '/';
    }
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
