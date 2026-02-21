import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { AgentTokensService } from '@/agent-tokens/agent-tokens.service';
import type { McpAuthContext } from './mcp.types';
import { McpRateLimitService } from './mcp-rate-limit.service';
import { McpOAuthService } from './mcp-oauth.service';

type McpRequest = Request & { mcpAuth?: McpAuthContext };

@Injectable()
export class McpAuthGuard implements CanActivate {
  private readonly logger = new Logger(McpAuthGuard.name);

  constructor(
    private readonly agentTokensService: AgentTokensService,
    private readonly rateLimiter: McpRateLimitService,
    private readonly oauthService: McpOAuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<McpRequest>();
    const response = context.switchToHttp().getResponse<{ setHeader: (name: string, value: string) => void }>();
    const authorization = request.headers.authorization;

    if (!authorization?.startsWith('Bearer ')) {
      response.setHeader('WWW-Authenticate', this.oauthService.getBearerAuthenticateHeader());
      throw new UnauthorizedException('Missing bearer token');
    }

    const token = authorization.slice('Bearer '.length).trim();
    if (!token) {
      response.setHeader('WWW-Authenticate', this.oauthService.getBearerAuthenticateHeader());
      throw new UnauthorizedException('Missing bearer token');
    }

    const auth = await this.authenticateAny(token, response);
    this.rateLimiter.assertWithinLimit(auth.tokenId);
    request.mcpAuth = {
      tokenId: auth.tokenId,
      userId: auth.userId,
      organizationId: auth.organizationId,
      scopes: auth.scopes,
    };

    return true;
  }

  private async authenticateAny(
    token: string,
    response: { setHeader: (name: string, value: string) => void },
  ): Promise<McpAuthContext> {
    try {
      return await this.agentTokensService.authenticateToken(token);
    } catch (patError) {
      if (!this.isAuthFailure(patError)) {
        throw patError;
      }

      try {
        return this.oauthService.authenticateAccessToken(token);
      } catch (oauthError) {
        if (!this.isAuthFailure(oauthError)) {
          throw oauthError;
        }

        this.logger.debug(
          `MCP authentication failed for both PAT and OAuth token: ${
            oauthError instanceof Error ? oauthError.message : 'unknown error'
          }`,
        );
        response.setHeader('WWW-Authenticate', this.oauthService.getBearerAuthenticateHeader());
        throw new UnauthorizedException({
          message: 'Invalid bearer token',
          error: 'invalid_token',
          hint:
            'Use PAT bearer token or OAuth device flow via /api/mcp/oauth/device/start and /api/mcp/oauth/token',
        });
      }
    }
  }

  private isAuthFailure(error: unknown): boolean {
    if (error instanceof UnauthorizedException) return true;
    if (error instanceof HttpException) {
      return error.getStatus() === HttpStatus.UNAUTHORIZED;
    }
    return false;
  }
}
