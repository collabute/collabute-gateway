import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { ZodError } from 'zod';
import { safeRequestPath } from '../utils/safe-request-path';

interface ErrorResponse {
  success: false;
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
  requestId: string;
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
    const requestId = this.getRequestId(request);
    const path = safeRequestPath(request.url);

    response.setHeader('x-request-id', requestId);

    // A schema.parse() that throws is bad input, not a server fault.
    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : exception instanceof ZodError
          ? HttpStatus.BAD_REQUEST
          : HttpStatus.INTERNAL_SERVER_ERROR;

    if (exception instanceof HttpException) {
      const exceptionResponse = exception.getResponse();
      if (
        this.shouldPassthroughMcpErrorPayload(request.url, exceptionResponse) &&
        typeof exceptionResponse === 'object' &&
        exceptionResponse !== null
      ) {
        if (status >= 500) {
          this.logger.error(
            `${request.method} ${path} [${requestId}] - ${status}`,
            exception instanceof Error ? exception.stack : exception,
          );
        } else {
          this.logger.warn(`${request.method} ${path} [${requestId}] - ${status}`);
        }

        response.status(status).json(exceptionResponse);
        return;
      }
    }

    const errorResponse: ErrorResponse = {
      success: false,
      error: this.getErrorObject(exception, status),
      requestId,
      timestamp: new Date().toISOString(),
      path,
    };

    if (status >= 500) {
      this.logger.error(
        `${request.method} ${path} [${requestId}] - ${status}`,
        exception instanceof Error ? exception.stack : exception,
      );
    } else {
      this.logger.warn(`${request.method} ${path} [${requestId}] - ${status}`);
    }

    response.status(status).json(errorResponse);
  }

  private getErrorObject(exception: unknown, status: number): ErrorResponse['error'] {
    if (exception instanceof HttpException) {
      const exceptionResponse = exception.getResponse();

      if (typeof exceptionResponse === 'object' && exceptionResponse !== null) {
        const response = exceptionResponse as Record<string, unknown>;
        const nestedError =
          response.error && typeof response.error === 'object'
            ? (response.error as Record<string, unknown>)
            : null;

        const message =
          typeof response.message === 'string'
            ? response.message
            : Array.isArray(response.message)
              ? describeIssues(response.message)
              : typeof nestedError?.message === 'string'
                ? nestedError.message
                : exception.message;

        return {
          code:
            (typeof response.code === 'string'
              ? response.code
              : typeof nestedError?.code === 'string'
                ? nestedError.code
                : this.getErrorCode(status)) || this.getErrorCode(status),
          message: this.sanitizeMessage(status, message || exception.message),
          details:
            status >= HttpStatus.INTERNAL_SERVER_ERROR
              ? undefined
              : (response.details ??
                (nestedError && 'details' in nestedError ? nestedError.details : undefined)),
        };
      }

      return {
        code: this.getErrorCode(status),
        message: this.sanitizeMessage(status, exception.message),
      };
    }

    if (exception instanceof ZodError) {
      return { code: this.getErrorCode(status), message: describeIssues(exception.issues) };
    }

    if (exception instanceof Error) {
      return {
        code: this.getErrorCode(status),
        message: this.sanitizeMessage(status, exception.message),
      };
    }

    return {
      code: this.getErrorCode(status),
      message: 'An unexpected error occurred',
    };
  }

  private sanitizeMessage(status: number, message: string): string {
    if (status >= HttpStatus.INTERNAL_SERVER_ERROR) {
      return 'An unexpected error occurred';
    }

    return message;
  }

  private getErrorCode(status: number): string {
    const codes: Record<number, string> = {
      400: 'BAD_REQUEST',
      401: 'UNAUTHORIZED',
      402: 'PAYMENT_REQUIRED',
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

  private getRequestId(request: Request): string {
    const incoming = request.headers['x-request-id'];
    return typeof incoming === 'string' && incoming.trim().length > 0
      ? incoming
      : 'unknown-request';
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

/**
 * `new BadRequestException(zodResult.error.issues)` puts an issue array in
 * `message`; Nest would otherwise report "Bad Request Exception". Turn the
 * issues into one readable sentence, e.g. "displayName: String must contain
 * at most 80 character(s)".
 */
function describeIssues(issues: unknown[]): string {
  const parts = issues.flatMap((issue) => {
    if (typeof issue === 'string') return issue.trim() ? [issue.trim()] : [];
    if (!issue || typeof issue !== 'object') return [];
    const record = issue as { message?: unknown; path?: unknown };
    const text = typeof record.message === 'string' ? record.message.trim() : '';
    if (!text) return [];
    const path = Array.isArray(record.path) ? record.path.join('.') : '';
    return [path ? `${path}: ${text}` : text];
  });
  return parts.length > 0 ? parts.slice(0, 5).join('; ') : 'The request is invalid.';
}
