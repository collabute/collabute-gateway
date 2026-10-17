import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { json, Request, Response, NextFunction, urlencoded } from 'express';
import { IncomingMessage } from 'http';
import { Duplex } from 'stream';
import { loadEnv } from './core/config/env';
import { AppModule } from './app.module';
import { isRecallCaptureWebhookUrl, jsonBodyLimitFor } from './core/http/json-body-limit';
import { ConfigService } from './core/config/config.service';
import { WebSocketProxyService } from './edge/proxy/services/websocket-proxy.service';
import { buildAllowedCorsOrigins, isAllowedCorsOrigin } from './core/common/cors';
import { safeRequestPath } from './core/common/utils/safe-request-path';
import { INNGEST_GATEWAY_SERVE_PATH, syncInngestApp } from './jobs/inngest/inngest-sync';

loadEnv();

interface RawBodyRequest extends IncomingMessage {
  rawBody?: Buffer;
}

const LOG_LEVEL = process.env.LOG_LEVEL ?? 'info';
const nestLoggerLevels: readonly ('error' | 'warn' | 'log' | 'debug')[] =
  LOG_LEVEL === 'debug' || LOG_LEVEL === 'trace'
    ? ['error', 'warn', 'log', 'debug']
    : ['error', 'warn', 'log'];

async function bootstrap() {
  const logger = new Logger('Bootstrap');

  const app = await NestFactory.create(AppModule, {
    logger: [...nestLoggerLevels],
    rawBody: true, // Enable raw body access
  });
  app.getHttpAdapter().getInstance().set('trust proxy', 1);

  const configService = app.get(ConfigService);
  const wsProxyService = app.get(WebSocketProxyService);
  const allowedCorsOrigins = buildAllowedCorsOrigins(configService);

  app.use(helmet());

  app.enableCors({
    origin(origin: string | undefined, callback: (error: Error | null, allow?: boolean) => void) {
      if (!origin || isAllowedCorsOrigin(origin, allowedCorsOrigins)) {
        callback(null, true);
        return;
      }

      callback(null, false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Origin',
      'X-Requested-With',
      'Content-Type',
      'Accept',
      'Authorization',
      'X-Request-ID',
      'MCP-Protocol-Version',
      'MCP-Session-Id',
      'Last-Event-ID',
    ],
    maxAge: 86400,
  });

  // OAuth token/device endpoints often use application/x-www-form-urlencoded.
  app.use('/api/mcp/oauth', urlencoded({ extended: false, limit: '20kb' }));

  // The email preference-center page is a plain server-rendered HTML <form>
  // (no JS) submitted by real browsers, which POST as
  // application/x-www-form-urlencoded, not JSON.
  app.use('/email-preferences', urlencoded({ extended: false, limit: '20kb' }));

  // JSON body parser with route-specific limits
  // Default limit is conservative to prevent memory exhaustion attacks
  // Chat file parts and durable audio chunks use bounded inline base64 data.
  // All other JSON routes stay on the conservative default.
  app.use((req: Request, res: Response, next: NextFunction) => {
    const limit = jsonBodyLimitFor(req.url);

    json({
      limit,
      verify: (reqWithRawBody: RawBodyRequest, _res, buf) => {
        // Store raw body for webhook signature verification
        if (
          reqWithRawBody.url?.startsWith('/api/webhooks/') ||
          isRecallCaptureWebhookUrl(reqWithRawBody.url) ||
          reqWithRawBody.url?.startsWith('/api/auth/actions') ||
          reqWithRawBody.url?.startsWith('/api/inngest') ||
          reqWithRawBody.url?.startsWith('/api/slack/') ||
          reqWithRawBody.url?.startsWith('/slack/') ||
          reqWithRawBody.url?.startsWith('/api/linear/agent/webhook') ||
          reqWithRawBody.url?.startsWith('/api/booking-webhooks/')
        ) {
          reqWithRawBody.rawBody = buf;
        }
      },
    })(req, res, next);
  });

  app.use(cookieParser());

  app.enableShutdownHooks();

  const port = configService.get('PORT');
  const env = configService.get('NODE_ENV');

  const server = await app.listen(port);

  // Handle WebSocket upgrades
  server.on('upgrade', async (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (LOG_LEVEL === 'debug' || LOG_LEVEL === 'trace') {
      logger.debug(`WebSocket upgrade request received: ${safeRequestPath(request.url)}`);
    }

    try {
      await wsProxyService.proxyWebSocket({
        request,
        socket,
        head,
      });
    } catch (error) {
      logger.error('WebSocket upgrade error:', error);
      socket.destroy();
    }
  });

  const meetingUrl = configService.get('MEETING_SERVICE_URL') ?? 'http://localhost:3001';
  const taskUrl = configService.get('TASK_SERVICE_URL') ?? 'http://localhost:3004';
  const communicationUrl =
    configService.get('COMMUNICATION_SERVICE_URL') ?? 'http://localhost:3003';

  logger.log(`Gateway running on port ${port} in ${env} mode`);
  logger.log(`WebSocket proxy enabled for configured routes`);
  logger.log('Backend services:');
  logger.log(`  - Meeting: ${meetingUrl}`);
  logger.log(`  - Task: ${taskUrl}`);
  logger.log(`  - Communication: ${communicationUrl}`);

  // Fire-and-forget: a failed sync must never take the gateway down.
  void syncInngestApp({
    port,
    servePath: INNGEST_GATEWAY_SERVE_PATH,
    env: process.env,
    logger: {
      info: (message) => logger.log(message),
      warn: (message) => logger.warn(message),
    },
  });
}

bootstrap().catch((error) => {
  const logger = new Logger('Bootstrap');
  logger.error('Failed to start application', error);
  process.exit(1);
});
