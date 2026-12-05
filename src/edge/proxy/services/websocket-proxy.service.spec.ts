import { createHmac } from 'crypto';
import { EventEmitter } from 'events';
import type { IncomingMessage } from 'http';
import net from 'net';
import type { Duplex } from 'stream';
import tls from 'tls';
import { WEBSOCKET_TLS_GROUPS, WebSocketProxyService } from './websocket-proxy.service';
import type { IRouteRegistry } from '@/edge/routing/interfaces/route-registry.interface';
import type {
  ISessionEnricher,
  ISessionValidator,
} from '@/identity/session/interfaces/session-validator.interface';
import type { RequestUser, SessionUser } from '@/identity/session/types';
import type { ConfigService } from '@/core/config/config.service';
import { INTERNAL_CONTEXT_HEADER } from '../internal-context';

class MockSocket extends EventEmitter {
  destroyed = false;
  write = jest.fn();
  destroy = jest.fn(() => {
    this.destroyed = true;
  });
  pipe = jest.fn(() => this);
  setTimeout = jest.fn();
}

describe('WebSocketProxyService', () => {
  const internalKey = 'k'.repeat(32);
  let service: WebSocketProxyService;
  let routeRegistry: jest.Mocked<IRouteRegistry>;
  let sessionValidator: jest.Mocked<ISessionValidator>;
  let sessionEnricher: jest.Mocked<ISessionEnricher>;
  let netConnectSpy: jest.SpiedFunction<typeof net.connect>;
  let tlsConnectSpy: jest.SpiedFunction<typeof tls.connect>;
  let backendSocket: MockSocket;
  let connectCallback: (() => void) | undefined;

  beforeEach(() => {
    backendSocket = new MockSocket();
    connectCallback = undefined;
    netConnectSpy = jest.spyOn(net, 'connect').mockImplementation(((
      _options: unknown,
      callback?: () => void,
    ) => {
      connectCallback = callback;
      return backendSocket as unknown as net.Socket;
    }) as typeof net.connect);
    tlsConnectSpy = jest.spyOn(tls, 'connect').mockImplementation(((
      _options: unknown,
      callback?: () => void,
    ) => {
      connectCallback = callback;
      return backendSocket as unknown as tls.TLSSocket;
    }) as typeof tls.connect);

    routeRegistry = {
      isPublicRoute: jest.fn(),
      getRouteMatch: jest.fn().mockReturnValue({
        isPublic: false,
        handlerType: 'websocket',
        service: 'meeting',
        backendUrl: 'http://meeting-service',
        timeout: 30000,
      }),
      getBackendUrl: jest.fn(),
      getBackendTimeout: jest.fn(),
    };

    sessionValidator = {
      validateSession: jest.fn(),
      getVerifiedSessionId: jest.fn(),
      getVerifiedSessionMetadata: jest.fn(),
    };

    sessionEnricher = {
      enrichUser: jest.fn(),
    };

    service = new WebSocketProxyService(
      routeRegistry,
      {
        get: jest.fn((key: string) => (key === 'INTERNAL_SERVICE_KEY' ? internalKey : undefined)),
      } as unknown as ConfigService,
      sessionValidator,
      sessionEnricher,
    );
  });

  afterEach(() => {
    netConnectSpy.mockRestore();
    tlsConnectSpy.mockRestore();
  });

  it('rejects websocket upgrades without a session token', async () => {
    const socket = createSocket();
    const warnSpy = jest.spyOn(
      (service as unknown as { logger: { warn: (message: string) => void } }).logger,
      'warn',
    );

    await service.proxyWebSocket({
      request: createRequest(),
      socket,
      head: Buffer.alloc(0),
    });

    expect(sessionValidator.validateSession).not.toHaveBeenCalled();
    expect(socket.write).toHaveBeenCalledWith(expect.stringContaining('401 Unauthorized'));
    expect(socket.destroy).toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('missing_token'));
  });

  it('rejects websocket upgrades with an invalid session token', async () => {
    const socket = createSocket();
    const warnSpy = jest.spyOn(
      (service as unknown as { logger: { warn: (message: string) => void } }).logger,
      'warn',
    );
    sessionValidator.validateSession.mockResolvedValue(null);

    await service.proxyWebSocket({
      request: createRequest({ authorization: 'Bearer bad-token' }),
      socket,
      head: Buffer.alloc(0),
    });

    expect(sessionValidator.validateSession).toHaveBeenCalledWith('bad-token');
    expect(sessionEnricher.enrichUser).not.toHaveBeenCalled();
    expect(socket.write).toHaveBeenCalledWith(expect.stringContaining('401 Unauthorized'));
    expect(socket.destroy).toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('invalid_token'));
    expect(warnSpy.mock.calls.join('\n')).not.toContain('bad-token');
  });

  it('never logs websocket query secrets', async () => {
    const socket = createSocket();
    const request = createRequest({ authorization: 'Bearer invalid-token' });
    request.url = '/socket.io/?access_token=super-secret&meeting=private';
    sessionValidator.validateSession.mockResolvedValue(null);
    const warnSpy = jest.spyOn(
      (service as unknown as { logger: { warn: (message: string) => void } }).logger,
      'warn',
    );
    await service.proxyWebSocket({ request, socket, head: Buffer.alloc(0) });
    expect(warnSpy.mock.calls.join('\n')).toContain('/socket.io/');
    expect(warnSpy.mock.calls.join('\n')).not.toContain('super-secret');
    expect(warnSpy.mock.calls.join('\n')).not.toContain('meeting=private');
  });

  it('rejects websocket upgrades when the user has no active organization', async () => {
    const socket = createSocket();
    const warnSpy = jest.spyOn(
      (service as unknown as { logger: { warn: (message: string) => void } }).logger,
      'warn',
    );
    const user = createUser();
    user.activeOrganizationId = null;
    user.session.activeOrganizationId = null;
    sessionValidator.validateSession.mockResolvedValue(createSessionUser());
    sessionEnricher.enrichUser.mockResolvedValue(user);

    await service.proxyWebSocket({
      request: createRequest({ authorization: 'Bearer valid-token' }),
      socket,
      head: Buffer.alloc(0),
    });

    expect(socket.write).toHaveBeenCalledWith(expect.stringContaining('401 Unauthorized'));
    expect(socket.destroy).toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('missing_active_organization'));
  });

  it('builds a signed internal context for authenticated websocket upgrades', () => {
    const request = createRequest({ 'x-request-id': 'req-1' });
    const user = createUser();

    const headers = (
      service as unknown as {
        buildBackendHeaders: (
          request: IncomingMessage,
          user: RequestUser,
        ) => Record<string, string>;
      }
    ).buildBackendHeaders(request, user);

    const signedContext = headers[INTERNAL_CONTEXT_HEADER];
    const [payload, signature] = signedContext.split('.');
    const expectedSignature = createHmac('sha256', internalKey).update(payload).digest('base64url');
    const decodedPayload = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      userId: string;
      organizationId: string;
      requestId: string;
      captureSurface: string;
      captureClientSessionId: string;
      captureProvenanceVersion: number;
      captureBinding: string;
      version: number;
      audience: string;
      method: string;
      path: string;
      jti: string;
    };

    expect(signature).toBe(expectedSignature);
    expect(decodedPayload).toEqual(
      expect.objectContaining({
        userId: 'user-1',
        organizationId: 'org-1',
        requestId: 'req-1',
        version: 2,
        audience: 'meeting',
        method: 'GET',
        path: '/socket.io/',
        captureSurface: 'WEB',
        captureClientSessionId: 'capture-client-session-1',
        captureProvenanceVersion: 1,
      }),
    );
    expect(decodedPayload.captureBinding).toMatch(/^[0-9a-f]{64}$/);
    expect(decodedPayload.jti).toEqual(expect.any(String));
    expect(headers['X-User-ID']).toBe('user-1');
    expect(headers['X-Organization-ID']).toBe('org-1');
  });

  it('closes a trusted capture socket within 15 seconds after provenance revocation', async () => {
    jest.useFakeTimers();
    try {
      const socket = createSocket();
      const user = createUser();
      sessionValidator.validateSession.mockResolvedValue({
        id: 'user-1',
        workosId: 'user-1',
        email: user.email,
        name: user.name,
        image: null,
        verifiedSession: {
          sid: 'verified-session-1',
          userId: 'user-1',
          organizationId: 'org-1',
          issuedAt: new Date(Date.now() - 1_000),
          expiresAt: new Date(Date.now() + 60_000),
        },
      });
      sessionEnricher.enrichUser.mockResolvedValue(user);
      (service as unknown as { captureProvenance: unknown }).captureProvenance = {
        resolveForUser: jest.fn().mockResolvedValue({
          surface: 'LEGACY',
          clientSessionId: null,
          installationIdSha256: null,
          membershipId: null,
          version: null,
          expiresAt: null,
        }),
      };
      (
        service as unknown as {
          scheduleTrustedCaptureRevalidation(
            socket: Duplex,
            token: string,
            user: RequestUser,
          ): void;
        }
      ).scheduleTrustedCaptureRevalidation(socket, 'valid-token', user);

      await jest.advanceTimersByTimeAsync(15_000);
      expect(socket.destroy).toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not overflow the Node timer and close a long-lived trusted socket immediately', () => {
    jest.useFakeTimers();
    try {
      const socket = createSocket();
      const user = createUser();
      const farFuture = new Date(Date.now() + 100 * 24 * 60 * 60 * 1000);
      user.verifiedSessionExpiresAt = farFuture;
      user.captureSession!.expiresAt = farFuture;
      (
        service as unknown as {
          scheduleTrustedCaptureRevalidation(
            socket: Duplex,
            token: string,
            user: RequestUser,
          ): void;
        }
      ).scheduleTrustedCaptureRevalidation(socket, 'valid-token', user);
      jest.advanceTimersByTime(1);
      expect(socket.destroy).not.toHaveBeenCalled();
      socket.emit('close');
    } finally {
      jest.useRealTimers();
    }
  });

  describe('Flow in Chrome socket tickets', () => {
    const ticket = `cbt_${'t'.repeat(32)}`;
    let companion: {
      redeemAgentSocketTicket: jest.Mock;
      isAgentInstallationLive: jest.Mock;
    };
    let extensionService: WebSocketProxyService;

    beforeEach(() => {
      companion = {
        redeemAgentSocketTicket: jest.fn(),
        isAgentInstallationLive: jest.fn().mockResolvedValue(true),
      };
      extensionService = new WebSocketProxyService(
        routeRegistry,
        {
          get: jest.fn((key: string) => (key === 'INTERNAL_SERVICE_KEY' ? internalKey : undefined)),
        } as unknown as ConfigService,
        sessionValidator,
        sessionEnricher,
        undefined,
        companion as never,
      );
    });

    function ticketRequest(): IncomingMessage {
      return {
        url: `/socket.io/?EIO=4&transport=websocket&companionTicket=${ticket}`,
        httpVersion: '1.1',
        headers: {},
        socket: { remoteAddress: '127.0.0.1' },
      } as unknown as IncomingMessage;
    }

    it('rejects an unknown or used ticket without trying a session', async () => {
      companion.redeemAgentSocketTicket.mockResolvedValue(null);
      const socket = createSocket();

      await extensionService.proxyWebSocket({ request: ticketRequest(), socket, head: Buffer.alloc(0) });

      expect(companion.redeemAgentSocketTicket).toHaveBeenCalledWith(ticket);
      expect(sessionValidator.validateSession).not.toHaveBeenCalled();
      expect(socket.write).toHaveBeenCalledWith(expect.stringContaining('401 Unauthorized'));
      expect(netConnectSpy).not.toHaveBeenCalled();
    });

    it('marks the proxied socket as the browser extension in the signed context', async () => {
      companion.redeemAgentSocketTicket.mockResolvedValue({
        user: createUser(),
        installationId: 'install-1',
        credentialSha256: 'c'.repeat(64),
      });
      const socket = createSocket();

      await extensionService.proxyWebSocket({ request: ticketRequest(), socket, head: Buffer.alloc(0) });
      connectCallback?.();

      const written = String(backendSocket.write.mock.calls[0]?.[0] ?? '');
      const header = written
        .split('\r\n')
        .find((line) => line.toLowerCase().startsWith(`${INTERNAL_CONTEXT_HEADER}:`));
      const payload = JSON.parse(
        Buffer.from(header!.split(': ')[1].split('.')[0], 'base64url').toString('utf8'),
      ) as Record<string, unknown>;
      expect(payload).toEqual(
        expect.objectContaining({
          userId: 'user-1',
          organizationId: 'org-1',
          clientSurface: 'browser-extension',
          browserInstallationId: 'install-1',
        }),
      );
    });
  });

  it('proxies authenticated websocket upgrades with a raw tunnel', async () => {
    const socket = createSocket();
    const request = createRequest({
      authorization: 'Bearer valid-token',
      'x-user-id': 'spoofed-user',
      [INTERNAL_CONTEXT_HEADER]: 'spoofed-context',
    });
    const user = createUser();
    const sessionUser = createSessionUser();

    sessionValidator.validateSession.mockResolvedValue(sessionUser);
    sessionEnricher.enrichUser.mockResolvedValue(user);

    await service.proxyWebSocket({
      request,
      socket,
      head: Buffer.alloc(0),
    });

    expect(netConnectSpy).toHaveBeenCalledWith(
      { host: 'meeting-service', port: 80 },
      expect.any(Function),
    );
    expect(tlsConnectSpy).not.toHaveBeenCalled();
    expect(request.headers['x-user-id']).toBeUndefined();
    expect(request.headers[INTERNAL_CONTEXT_HEADER]).toBeUndefined();
  });

  it('writes a sanitized upgrade request with signed backend headers', async () => {
    const socket = createSocket();
    const request = createRequest({
      authorization: 'Bearer valid-token',
      host: 'api.collabute.ai',
      connection: 'Upgrade',
      upgrade: 'websocket',
      'sec-websocket-key': 'client-key',
      'sec-websocket-version': '13',
      'x-user-id': 'spoofed-user',
      [INTERNAL_CONTEXT_HEADER]: 'spoofed-context',
    });
    const user = createUser();
    const sessionUser = createSessionUser();

    sessionValidator.validateSession.mockResolvedValue(sessionUser);
    sessionEnricher.enrichUser.mockResolvedValue(user);

    await service.proxyWebSocket({
      request,
      socket,
      head: Buffer.from('queued-head'),
    });

    expect(connectCallback).toBeDefined();
    connectCallback?.();

    const rawRequest = backendSocket.write.mock.calls[0][0] as Buffer;
    const rawRequestText = rawRequest.toString('utf8');

    expect(rawRequestText).toContain('GET /socket.io/?EIO=4&transport=websocket HTTP/1.1\r\n');
    expect(rawRequestText).toContain('Host: meeting-service\r\n');
    expect(rawRequestText).toContain('Connection: Upgrade\r\n');
    expect(rawRequestText).toContain('Upgrade: websocket\r\n');
    expect(rawRequestText).toContain('authorization: Bearer valid-token\r\n');
    expect(rawRequestText).toContain('sec-websocket-key: client-key\r\n');
    expect(rawRequestText).toContain('X-User-ID: user-1\r\n');
    expect(rawRequestText).toContain('X-Organization-ID: org-1\r\n');
    expect(rawRequestText).toContain(`${INTERNAL_CONTEXT_HEADER}: `);
    expect(rawRequestText).not.toContain('spoofed-user');
    expect(rawRequestText).not.toContain('spoofed-context');
    expect(backendSocket.write).toHaveBeenCalledWith(Buffer.from('queued-head'));
    expect(socket.pipe).toHaveBeenCalledWith(backendSocket);
    expect(backendSocket.pipe).toHaveBeenCalledWith(socket);
  });

  it('uses TLS for secure websocket backends', async () => {
    routeRegistry.getRouteMatch.mockReturnValue({
      isPublic: false,
      handlerType: 'websocket',
      service: 'meeting',
      backendUrl: 'https://meeting-service.example.com',
      timeout: 30000,
    });
    const socket = createSocket();
    const request = createRequest({ authorization: 'Bearer valid-token' });
    const user = createUser();
    const sessionUser = createSessionUser();

    sessionValidator.validateSession.mockResolvedValue(sessionUser);
    sessionEnricher.enrichUser.mockResolvedValue(user);

    await service.proxyWebSocket({
      request,
      socket,
      head: Buffer.alloc(0),
    });

    expect(tlsConnectSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        host: 'meeting-service.example.com',
        port: 443,
        servername: 'meeting-service.example.com',
        ecdhCurve: WEBSOCKET_TLS_GROUPS,
      }),
      expect.any(Function),
    );
    const tlsOptions = tlsConnectSpy.mock.calls[0]?.[0];
    expect(tlsOptions).not.toHaveProperty('ciphers');
    expect(tlsOptions).not.toHaveProperty('sigalgs');
    expect(netConnectSpy).not.toHaveBeenCalled();
  });

  it('prefers the TLS 1.3 hybrid group and keeps classical fallbacks', () => {
    expect(WEBSOCKET_TLS_GROUPS.split(':')).toEqual([
      'X25519MLKEM768',
      'X25519',
      'P-256',
      'P-384',
    ]);
  });
});

function createRequest(headers: Record<string, string> = {}): IncomingMessage {
  return {
    url: '/socket.io/?EIO=4&transport=websocket',
    httpVersion: '1.1',
    headers,
    socket: { remoteAddress: '127.0.0.1' },
  } as unknown as IncomingMessage;
}

function createSocket(): Duplex & MockSocket {
  return new MockSocket() as unknown as Duplex & MockSocket;
}

function createUser(): RequestUser {
  return {
    id: 'user-1',
    email: 'user@example.com',
    name: 'User One',
    image: null,
    emailVerified: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    session: {
      id: 'session-1',
      userId: 'user-1',
      token: 'session-token',
      expiresAt: new Date(Date.now() + 3600_000),
      createdAt: new Date(),
      updatedAt: new Date(),
      ipAddress: null,
      userAgent: null,
      activeOrganizationId: 'org-1',
    },
    activeOrganizationId: 'org-1',
    captureSession: {
      surface: 'WEB',
      clientSessionId: 'capture-client-session-1',
      installationIdSha256: null,
      membershipId: 'membership-1',
      version: 1,
      expiresAt: new Date(Date.now() + 60_000),
    },
    membership: {
      id: 'membership-1',
      organizationId: 'org-1',
      userId: 'user-1',
      role: 'admin',
      createdAt: new Date(),
    },
    permissions: ['meeting:write'],
    slackIdentity: null,
  };
}

function createSessionUser(): SessionUser {
  return {
    id: 'user-1',
    workosId: 'workos-user-1',
    email: 'user@example.com',
    name: 'User One',
    image: null,
    organizationId: 'org-1',
  };
}
