import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import type { McpAuthContext } from './mcp.types';
import { McpRateLimitService } from './mcp-rate-limit.service';
import { McpOAuthService } from './mcp-oauth.service';

type McpRequest = Request & { mcpAuth?: McpAuthContext };

@Injectable()
export class McpAuthGuard implements CanActivate {
  private readonly logger = new Logger(McpAuthGuard.name);

  constructor(
    private readonly rateLimiter: McpRateLimitService,
    private readonly oauthService: McpOAuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<McpRequest>();
    const response = context
      .switchToHttp()
      .getResponse<{ setHeader: (name: string, value: string) => void }>();
    const authorization = request.headers.authorization;

    if (!authorization?.startsWith('Bearer ')) {
      response.setHeader('WWW-Authenticate', this.oauthService.getBearerAuthenticateHeader());
      throw new UnauthorizedException({
        error: 'invalid_token',
        error_description: 'Missing bearer token',
      });
    }

    const token = authorization.slice('Bearer '.length).trim();
    if (!token) {
      response.setHeader('WWW-Authenticate', this.oauthService.getBearerAuthenticateHeader());
      throw new UnauthorizedException({
        error: 'invalid_token',
        error_description: 'Missing bearer token',
      });
    }

    const auth = await this.authenticateOAuth(token, response);
    this.rateLimiter.assertWithinLimit(auth.tokenId);
    request.mcpAuth = {
      tokenId: auth.tokenId,
      userId: auth.userId,
      organizationId: auth.organizationId,
      scopes: auth.scopes,
      clientId: auth.clientId,
      authFlow: auth.authFlow,
    };

    return true;
  }

  private async authenticateOAuth(
    token: string,
    response: { setHeader: (name: string, value: string) => void },
  ): Promise<McpAuthContext> {
    try {
      return await this.oauthService.authenticateAccessToken(token);
    } catch (oauthError) {
      this.logger.debug(
        `MCP OAuth token authentication failed: ${
          oauthError instanceof Error ? oauthError.message : 'unknown error'
        }`,
      );
      response.setHeader('WWW-Authenticate', this.oauthService.getBearerAuthenticateHeader());
      throw new UnauthorizedException({
        error: 'invalid_token',
        error_description:
          'Invalid bearer token. Authenticate via OAuth authorization code (PKCE) or device flow.',
      });
    }
  }
}
