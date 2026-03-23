import { Injectable, NestInterceptor, ExecutionContext, CallHandler } from '@nestjs/common';
import { Observable } from 'rxjs';
import type { Request, Response } from 'express';
import { ConfigService } from '@/config/config.service';

@Injectable()
export class CorsInterceptor implements NestInterceptor {
  private readonly allowedOrigins: string[];

  constructor(private readonly configService: ConfigService) {
    const origins: string[] = [];

    const frontendUrl = this.configService.get('FRONTEND_URL');
    const appUrl = this.configService.get('APP_URL');
    const landingUrl = this.configService.get('LANDING_URL');

    if (frontendUrl) {
      origins.push(frontendUrl);
    }

    if (appUrl) {
      origins.push(appUrl);
    }

    if (landingUrl) {
      origins.push(landingUrl);
    }

    if (this.configService.isDevelopment) {
      origins.push(
        'http://localhost:3000',
        'http://localhost:3001',
        'http://localhost:5173',
        'http://127.0.0.1:3000',
        'http://127.0.0.1:5173',
      );
    }

    // Desktop app runs renderer on custom scheme in packaged builds.
    // Keep legacy schemes for backward compatibility.
    origins.push('file://', 'collabute://', 'collabute-app://', 'null');

    this.allowedOrigins = origins;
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
      'Origin, X-Requested-With, Content-Type, Accept, Authorization, X-Request-ID',
    );
    response.setHeader('Access-Control-Max-Age', '86400');

    if (request.method === 'OPTIONS') {
      response.status(204).send();
      return new Observable((subscriber) => subscriber.complete());
    }

    return next.handle();
  }

  private isAllowedOrigin(origin: string): boolean {
    return this.allowedOrigins.some((allowed) => {
      if (allowed.endsWith('://')) {
        return origin.startsWith(allowed);
      }
      return origin === allowed;
    });
  }
}
