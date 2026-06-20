import { Body, Controller, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { Public } from '@/core/common/decorators/public.decorator';
import { McpOAuthService } from './mcp-oauth.service';
import { McpRateLimitService } from './mcp-rate-limit.service';

const optionalText = (max: number) =>
  z.preprocess(
    (value) => (typeof value === 'string' && value.trim().length === 0 ? undefined : value),
    z.string().trim().min(1).max(max).optional(),
  );

const registerClientSchema = z.object({
  client_name: optionalText(120),
  redirect_uris: z.array(z.string().trim().min(1)).optional(),
  grant_types: z.array(z.string().trim().min(1)).optional(),
  response_types: z.array(z.string().trim().min(1)).optional(),
  scope: optionalText(500),
  token_endpoint_auth_method: optionalText(32),
});

@Controller()
export class McpOAuthCompatController {
  constructor(
    private readonly oauthService: McpOAuthService,
    private readonly rateLimiter: McpRateLimitService,
  ) {}

  // Compatibility alias for OAuth clients that default to /register when
  // registration_endpoint is not discovered yet.
  @Post('register')
  @Public()
  registerAlias(@Req() request: Request, @Body() body: unknown, @Res() response: Response) {
    this.rateLimiter.assertWithinLimit(this.oauthRateLimitKey(request, 'register'), 30, 60_000);
    const parsed = registerClientSchema.safeParse(body ?? {});
    if (!parsed.success) {
      return response.status(400).json({
        error: 'invalid_client_metadata',
        error_description: 'Invalid dynamic client registration payload',
      });
    }

    try {
      const registered = this.oauthService.registerPublicClient({
        clientName: parsed.data.client_name,
        redirectUris: parsed.data.redirect_uris,
        grantTypes: parsed.data.grant_types,
        responseTypes: parsed.data.response_types,
        scope: parsed.data.scope,
        tokenEndpointAuthMethod: parsed.data.token_endpoint_auth_method,
      });

      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('Pragma', 'no-cache');
      return response.status(201).json({
        client_id: registered.clientId,
        client_name: registered.clientName,
        redirect_uris: registered.redirectUris,
        grant_types: registered.grantTypes,
        response_types: registered.responseTypes,
        scope: registered.scope,
        token_endpoint_auth_method: registered.tokenEndpointAuthMethod,
        client_id_issued_at: registered.clientIdIssuedAt,
      });
    } catch {
      return response.status(400).json({
        error: 'invalid_client_metadata',
        error_description: 'Unable to register client',
      });
    }
  }

  private oauthRateLimitKey(request: Request, action: string): string {
    const ip = request.ip || request.socket.remoteAddress || 'unknown';
    return `mcp_oauth:${action}:${ip}`;
  }
}
