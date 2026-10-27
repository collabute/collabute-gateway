import { Injectable, NestInterceptor, ExecutionContext, CallHandler, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Observable } from 'rxjs';
import { tap } from 'rxjs/operators';
import type { Request, Response } from 'express';
import { safeRequestPath } from '../utils/safe-request-path';

// Completed requests at or above this duration log at warn so slow endpoints
// stand out in CloudWatch / container logs without enabling debug logging.
const SLOW_REQUEST_MS = 1000;

@Injectable()
export class LoggingInterceptor implements NestInterceptor {
  private readonly logger = new Logger('HTTP');

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const ctx = context.switchToHttp();
    const request = ctx.getRequest<Request>();
    const response = ctx.getResponse<Response>();

    const requestId = (request.headers['x-request-id'] as string) || randomUUID();
    request.headers['x-request-id'] = requestId;

    const { method, ip } = request;
    const path = safeRequestPath(request.url);
    const userAgent = request.get('user-agent') || '';

    const startTime = Date.now();

    this.logger.debug(`→ ${method} ${path} [${requestId}] ${ip} ${userAgent}`);

    return next.handle().pipe(
      tap({
        next: () => {
          const { statusCode } = response;
          const duration = Date.now() - startTime;
          const message = `← ${method} ${path} [${requestId}] ${statusCode} ${duration}ms`;
          if (duration >= SLOW_REQUEST_MS) {
            this.logger.warn(message);
          } else {
            this.logger.log(message);
          }
        },
        error: (error) => {
          const duration = Date.now() - startTime;
          const statusCode = error.status || 500;
          this.logger.error(
            `← ${method} ${path} [${requestId}] ${statusCode} ${duration}ms`,
            error instanceof Error ? error.stack : undefined,
          );
        },
      }),
    );
  }
}
