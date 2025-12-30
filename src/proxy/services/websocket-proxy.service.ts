import { Injectable, Logger } from '@nestjs/common';
import { IncomingMessage } from 'http';
import { Duplex } from 'stream';
import WebSocket from 'ws';
import type { IRouteRegistry } from '@/routing/interfaces/route-registry.interface';
import { ROUTE_REGISTRY } from '@/routing/interfaces/route-registry.interface';
import { Inject } from '@nestjs/common';

export interface WebSocketProxyContext {
  request: IncomingMessage;
  socket: Duplex;
  head: Buffer;
  userId?: string;
  organizationId?: string;
}

@Injectable()
export class WebSocketProxyService {
  private readonly logger = new Logger(WebSocketProxyService.name);

  constructor(
    @Inject(ROUTE_REGISTRY)
    private readonly routeRegistry: IRouteRegistry,
  ) {}

  async proxyWebSocket(context: WebSocketProxyContext): Promise<void> {
    const { request, socket, head, userId, organizationId } = context;
    const path = request.url || '/';

    const routeMatch = this.routeRegistry.getRouteMatch(path);

    if (routeMatch.handlerType !== 'websocket') {
      this.logger.error(`Route ${path} is not configured for WebSocket`);
      socket.destroy();
      return;
    }

    // Convert http:// to ws:// or https:// to wss://
    const backendWsUrl = routeMatch.backendUrl.replace(/^http/, 'ws');
    const targetUrl = `${backendWsUrl}${path}`;

    this.logger.log(
      `WebSocket upgrade: ${path} -> ${routeMatch.service} service at ${targetUrl}`,
    );

    try {
      // Create WebSocket connection to backend
      const ws = new WebSocket(targetUrl, {
        headers: {
          'X-User-ID': userId || '',
          'X-Organization-ID': organizationId || '',
          'X-Forwarded-For': request.socket.remoteAddress || '',
          'X-Forwarded-Proto': 'ws',
        },
      });

      // Handle backend connection errors
      ws.on('error', (error: Error) => {
        this.logger.error(`WebSocket backend error for ${path}:`, error);
        socket.destroy();
      });

      // Wait for backend connection to open
      ws.on('open', () => {
        this.logger.debug(`WebSocket backend connection established for ${path}`);

        // Create client WebSocket
        const wss = new WebSocket.Server({ noServer: true });

        wss.handleUpgrade(request, socket, head, (clientWs) => {
          // Forward messages from client to backend
          clientWs.on('message', (data: WebSocket.Data) => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(data);
            }
          });

          // Forward messages from backend to client
          ws.on('message', (data: WebSocket.Data) => {
            if (clientWs.readyState === WebSocket.OPEN) {
              clientWs.send(data);
            }
          });

          // Handle client disconnect
          clientWs.on('close', (code: number, reason: Buffer) => {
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
            clientWs.close();
          });

          // Handle errors
          clientWs.on('error', (error: Error) => {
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
}
