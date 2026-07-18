import { Injectable, NestInterceptor, ExecutionContext, CallHandler } from '@nestjs/common';
import { Observable } from 'rxjs';
import type { Request, Response } from 'express';
import { ConfigService } from '@/core/config/config.service';
import { buildAllowedCorsOrigins, isAllowedCorsOrigin } from '@/core/common/cors';

@Injectable()
export class CorsInterceptor implements NestInterceptor {
  private readonly allowedOrigins: string[];

  constructor(private readonly configService: ConfigService) {
    this.allowedOrigins = buildAllowedCorsOrigins(this.configService);
  }

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const ctx = context.switchToHttp();
    const request = ctx.getRequest<Request>();
    const response = ctx.getResponse<Response>();

    const origin = request.headers.origin;

    if (origin && this.isAllowedOrigin(origin)) {
      response.setHeader('Access-Control-Allow-Origin', origin);
    }

    response.setHeader('Access-Control-Allow-Credentials', 'true');
    response.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    response.setHeader(
      'Access-Control-Allow-Headers',
      'Origin, X-Requested-With, Content-Type, Accept, Authorization, X-Request-ID, MCP-Protocol-Version, MCP-Session-Id, Last-Event-ID',
    );
    response.setHeader('Access-Control-Max-Age', '86400');

    if (request.method === 'OPTIONS') {
      response.status(204).send();
      return new Observable((subscriber) => subscriber.complete());
    }

    return next.handle();
  }

  private isAllowedOrigin(origin: string): boolean {
    return isAllowedCorsOrigin(origin, this.allowedOrigins);
  }
}
