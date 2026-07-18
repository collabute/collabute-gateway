import {
  BadRequestException,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  NotAcceptableException,
} from '@nestjs/common';
import type { Request } from 'express';
import { ConfigService } from '@/core/config/config.service';
import { buildAllowedCorsOrigins, isAllowedCorsOrigin } from '@/core/common/cors';
import { isSupportedMcpProtocolVersion } from './mcp-protocol';

/**
 * Transport-level requirements for the public Streamable HTTP MCP endpoint.
 *
 * OAuth protects the data, but browser-originated requests need an additional
 * DNS-rebinding boundary. Native MCP clients such as Hermes do not send an
 * Origin header and are unaffected.
 */
@Injectable()
export class McpTransportGuard implements CanActivate {
  private readonly allowedOrigins: readonly string[];

  constructor(configService: ConfigService) {
    this.allowedOrigins = buildAllowedCorsOrigins(configService);
  }

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const origin = request.headers.origin;

    if (origin && !isAllowedCorsOrigin(origin, this.allowedOrigins)) {
      throw new ForbiddenException('Untrusted Origin for MCP endpoint');
    }

    if (request.method === 'POST' && !this.acceptsMcpResponse(request.headers.accept)) {
      throw new NotAcceptableException(
        'MCP clients must accept both application/json and text/event-stream responses',
      );
    }

    const protocolVersion = request.headers['mcp-protocol-version'];
    if (
      protocolVersion &&
      (Array.isArray(protocolVersion) || !isSupportedMcpProtocolVersion(protocolVersion))
    ) {
      throw new BadRequestException('Unsupported MCP-Protocol-Version');
    }

    return true;
  }

  private acceptsMcpResponse(accept: string | undefined): boolean {
    if (!accept) return false;
    const contentTypes = new Set(
      accept
        .split(',')
        .map((entry) => entry.split(';')[0]?.trim().toLowerCase()),
    );
    return contentTypes.has('application/json') && contentTypes.has('text/event-stream');
  }
}
