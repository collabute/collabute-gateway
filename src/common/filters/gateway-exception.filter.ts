import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';

interface ErrorResponse {
  success: false;
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
  timestamp: string;
  path: string;
}

@Catch()
export class GatewayExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(GatewayExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const status =
      exception instanceof HttpException ? exception.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;

    if (exception instanceof HttpException) {
      const exceptionResponse = exception.getResponse();
      if (
        this.shouldPassthroughMcpErrorPayload(request.url, exceptionResponse) &&
        typeof exceptionResponse === 'object' &&
        exceptionResponse !== null
      ) {
        if (status >= 500) {
          this.logger.error(
            `${request.method} ${request.url} - ${status}`,
            exception instanceof Error ? exception.stack : exception,
          );
        } else {
          this.logger.warn(`${request.method} ${request.url} - ${status}`);
        }

        response.status(status).json(exceptionResponse);
        return;
      }
    }

    const errorResponse: ErrorResponse = {
      success: false,
      error: this.getErrorObject(exception, status),
      timestamp: new Date().toISOString(),
      path: request.url,
    };

    if (status >= 500) {
      this.logger.error(
        `${request.method} ${request.url} - ${status}`,
        exception instanceof Error ? exception.stack : exception,
      );
    } else {
      this.logger.warn(`${request.method} ${request.url} - ${status}`);
    }

    response.status(status).json(errorResponse);
  }

  private getErrorObject(exception: unknown, status: number): ErrorResponse['error'] {
    if (exception instanceof HttpException) {
      const exceptionResponse = exception.getResponse();

      if (typeof exceptionResponse === 'object' && exceptionResponse !== null) {
        const response = exceptionResponse as Record<string, unknown>;

        return {
          code: this.getErrorCode(status),
          message: typeof response.message === 'string' ? response.message : exception.message,
          details: response.details,
        };
      }

      return {
        code: this.getErrorCode(status),
        message: exception.message,
      };
    }

    if (exception instanceof Error) {
      return {
        code: this.getErrorCode(status),
        message: exception.message,
      };
    }

    return {
      code: this.getErrorCode(status),
      message: 'An unexpected error occurred',
    };
  }

  private getErrorCode(status: number): string {
    const codes: Record<number, string> = {
      400: 'BAD_REQUEST',
      401: 'UNAUTHORIZED',
      403: 'FORBIDDEN',
      404: 'NOT_FOUND',
      409: 'CONFLICT',
      429: 'TOO_MANY_REQUESTS',
      500: 'INTERNAL_SERVER_ERROR',
      502: 'BAD_GATEWAY',
      503: 'SERVICE_UNAVAILABLE',
      504: 'GATEWAY_TIMEOUT',
    };

    return codes[status] || 'UNKNOWN_ERROR';
  }

  private isMcpOAuthRoute(path: string): boolean {
    return path.startsWith('/api/mcp/oauth') || path.startsWith('/api/mcp/.well-known/');
  }

  private isMcpRoute(path: string): boolean {
    return path === '/api/mcp' || path.startsWith('/api/mcp/');
  }

  private shouldPassthroughMcpErrorPayload(path: string, payload: unknown): boolean {
    if (!payload || typeof payload !== 'object') return false;

    const response = payload as Record<string, unknown>;

    // OAuth-compliant error payloads.
    if (
      (this.isMcpOAuthRoute(path) || this.isMcpRoute(path)) &&
      typeof response.error === 'string'
    ) {
      return true;
    }

    // JSON-RPC error envelopes from /api/mcp handler.
    if (this.isMcpRoute(path) && response.jsonrpc === '2.0' && typeof response.error === 'object') {
      return true;
    }

    return false;
  }
}
