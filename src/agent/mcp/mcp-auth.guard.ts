import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { AgentTokensService } from '@/agent/agent-tokens/agent-tokens.service';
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
    private readonly agentTokens: AgentTokensService,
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

    const auth = token.startsWith('clbt_pat_')
      ? await this.authenticateApiKey(token, response)
      : await this.authenticateOAuth(token, response);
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

  /** API keys, including the short-lived ones minted for coding agents at launch. */
  private async authenticateApiKey(
    token: string,
    response: { setHeader: (name: string, value: string) => void },
  ): Promise<McpAuthContext> {
    try {
      const auth = await this.agentTokens.authenticateToken(token);
      if (!(await this.oauthService.isActiveMember(auth.userId, auth.organizationId))) {
        throw new UnauthorizedException('User is no longer a member of this organization');
      }
      return {
        tokenId: `pat_${auth.tokenId}`,
        userId: auth.userId,
        organizationId: auth.organizationId,
        scopes: auth.scopes,
        authFlow: 'api_key',
      };
    } catch (error) {
      this.logger.debug(
        `MCP API key authentication failed: ${
          error instanceof Error ? error.message : 'unknown error'
        }`,
      );
      response.setHeader('WWW-Authenticate', this.oauthService.getBearerAuthenticateHeader());
      throw new UnauthorizedException({
        error: 'invalid_token',
        error_description: 'Invalid, expired or revoked API key.',
      });
    }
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
