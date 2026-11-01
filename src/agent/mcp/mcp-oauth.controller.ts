import { BadRequestException, Body, Controller, Get, Post, Req, Res, Query } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { Public } from '@/core/common/decorators/public.decorator';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import type { RequestUser } from '@/identity/session/types';
import {
  MCP_OAUTH_PAGE_CSP,
  describeMcpClient,
  renderApprovalFormPage,
  renderApprovalSuccessPage,
  renderAuthorizePage,
  renderOAuthErrorPage,
  renderOAuthRedirectPage,
  renderSignInRequiredPage,
} from './mcp-oauth-pages';
import { McpOAuthService } from './mcp-oauth.service';
import { McpRateLimitService } from './mcp-rate-limit.service';

const optionalText = (max: number) =>
  z.preprocess(
    (value) => (typeof value === 'string' && value.trim().length === 0 ? undefined : value),
    z.string().trim().min(1).max(max).optional(),
  );

const deviceStartSchema = z.object({
  clientName: z.string().trim().min(1).max(120).optional(),
  client_name: z.string().trim().min(1).max(120).optional(),
  client_id: z.string().trim().min(2).max(80).optional(),
  scopes: z.array(z.string().trim().min(1)).optional(),
  scope: z.string().trim().min(1).optional(),
  resource: z.string().trim().min(1).max(2_000).optional(),
});

const deviceApproveSchema = z.object({
  userCode: z.string().trim().min(4).max(32),
});

const authorizeRequestSchema = z.object({
  response_type: z.literal('code'),
  client_id: z.string().trim().min(2).max(80),
  client_name: optionalText(120),
  redirect_uri: z.string().trim().min(1),
  scope: optionalText(500),
  state: optionalText(500),
  code_challenge: z.string().trim().min(43).max(128),
  code_challenge_method: z.literal('S256').default('S256'),
  resource: z.string().trim().min(1).max(2_000).optional(),
});

const authorizeDecisionSchema = authorizeRequestSchema.extend({
  decision: z.enum(['approve', 'deny']).default('approve'),
});

const registerClientSchema = z.object({
  client_name: optionalText(120),
  redirect_uris: z.array(z.string().trim().min(1)).optional(),
  grant_types: z.array(z.string().trim().min(1)).optional(),
  response_types: z.array(z.string().trim().min(1)).optional(),
  scope: optionalText(500),
  token_endpoint_auth_method: optionalText(32),
});

const tokenRequestSchema = z.union([
  z.object({
    grant_type: z.literal('urn:ietf:params:oauth:grant-type:device_code'),
    device_code: z.string().min(1),
    resource: z.string().trim().min(1).max(2_000).optional(),
  }),
  z.object({
    grant_type: z.literal('refresh_token'),
    refresh_token: z.string().min(1),
    resource: z.string().trim().min(1).max(2_000).optional(),
  }),
  z.object({
    grant_type: z.literal('authorization_code'),
    code: z.string().min(1),
    client_id: z.string().trim().min(2).max(80),
    redirect_uri: z.string().trim().min(1),
    code_verifier: z.string().trim().min(43).max(128),
    resource: z.string().trim().min(1).max(2_000).optional(),
  }),
]);

@Controller('api/mcp')
export class McpOAuthController {
  constructor(
    private readonly oauth: McpOAuthService,
    private readonly rateLimiter: McpRateLimitService,
  ) {}

  @Get('.well-known/oauth-authorization-server')
  @Public()
  metadata() {
    return this.oauth.getAuthorizationServerMetadata();
  }

  @Get('.well-known/oauth-protected-resource')
  @Public()
  protectedResourceMetadata() {
    return this.oauth.getProtectedResourceMetadata('/api/mcp');
  }

  @Get('oauth/authorize')
  @Public()
  async authorize(
    @Req() request: Request,
    @CurrentUser() user: RequestUser | undefined,
    @Res() response: Response,
    @Query() query: unknown,
  ) {
    const parsed = authorizeRequestSchema.safeParse(query ?? {});
    if (!parsed.success) {
      throw new BadRequestException({
        error: 'invalid_request',
        error_description: 'Invalid authorization request',
        issues: parsed.error.issues,
      });
    }

    const safeRedirectUri = this.oauth.validateClientRedirect(parsed.data.redirect_uri);
    this.oauth.validateResourceIndicator(parsed.data.resource);
    const scopeString = (this.resolveScopes(parsed.data.scope) ?? []).join(' ');

    if (!user?.id || !user.activeOrganizationId) {
      const loginPath = this.buildLoginPath(
        request.originalUrl || request.url || '/api/mcp/oauth/authorize',
      );
      this.sendOAuthHtml(
        response,
        401,
        renderSignInRequiredPage(
          loginPath,
          describeMcpClient({
            clientName: parsed.data.client_name,
            redirectUri: safeRedirectUri,
          }),
        ),
      );
      return;
    }

    this.sendOAuthHtml(
      response,
      200,
      renderAuthorizePage({
        ...parsed.data,
        redirect_uri: safeRedirectUri,
        scope: scopeString,
        user,
      }),
    );
  }

  @Post('oauth/authorize')
  @Public()
  async authorizeDecision(
    @Req() request: Request,
    @CurrentUser() user: RequestUser | undefined,
    @Body() body: unknown,
    @Res() response: Response,
  ) {
    this.rateLimiter.assertWithinLimit(this.oauthRateLimitKey(request, 'authorize'), 30, 60_000);

    const parsed = authorizeDecisionSchema.safeParse(body ?? {});
    if (!parsed.success) {
      if (this.acceptsHtml(request)) {
        this.sendOAuthHtml(
          response,
          400,
          renderOAuthErrorPage(
            'Authorization failed',
            'Your approval request was incomplete or invalid. Go back to your app and connect Collabute again.',
          ),
        );
        return;
      }

      throw new BadRequestException({
        error: 'invalid_request',
        error_description: 'Invalid authorization decision request',
        issues: parsed.error.issues,
      });
    }

    const redirectUri = this.oauth.validateClientRedirect(parsed.data.redirect_uri);
    this.oauth.validateResourceIndicator(parsed.data.resource);

    if (!user?.id || !user.activeOrganizationId) {
      const loginPath = this.buildLoginPath(this.buildAuthorizeReturnPath(parsed.data));
      this.sendOAuthHtml(
        response,
        401,
        renderSignInRequiredPage(
          loginPath,
          describeMcpClient({ clientName: parsed.data.client_name, redirectUri }),
        ),
      );
      return;
    }

    if (parsed.data.decision === 'deny') {
      const deniedUrl = this.withOAuthQuery(redirectUri, {
        error: 'access_denied',
        ...(parsed.data.state ? { state: parsed.data.state } : {}),
      });
      return this.completeOAuthRedirect(response, deniedUrl, 'denied');
    }

    const scopeList = this.resolveScopes(parsed.data.scope);
    const clientId = this.oauth.normalizeClientIdentifier(
      parsed.data.client_id,
      parsed.data.client_name,
    );

    const authorization = await this.oauth.authorizeCodeGrant({
      clientId,
      clientName: parsed.data.client_name,
      redirectUri,
      userId: user.id,
      organizationId: user.activeOrganizationId,
      scopes: scopeList,
      codeChallenge: parsed.data.code_challenge,
      codeChallengeMethod: parsed.data.code_challenge_method,
    });

    const successUrl = this.withOAuthQuery(redirectUri, {
      code: authorization.code,
      ...(parsed.data.state ? { state: parsed.data.state } : {}),
      ...(authorization.scope ? { scope: authorization.scope } : {}),
    });

    return this.completeOAuthRedirect(response, successUrl);
  }

  @Get('oauth/device/approve')
  @Public()
  async approvalPage(
    @Req() request: Request,
    @CurrentUser() user: RequestUser | undefined,
    @Res() response: Response,
    @Query('user_code') userCodeFromQuery?: string,
  ) {
    const userCode = (userCodeFromQuery ?? '').trim().toUpperCase();
    const pending = await this.oauth.getPendingDeviceAuthorization(userCode);

    if (!user?.id || !user.activeOrganizationId) {
      const loginPath = this.buildLoginPath(
        request.originalUrl || request.url || '/api/mcp/oauth/device/approve',
      );
      this.sendOAuthHtml(
        response,
        401,
        renderSignInRequiredPage(loginPath, describeMcpClient({ clientName: pending?.clientName })),
      );
      return;
    }

    this.sendOAuthHtml(
      response,
      200,
      renderApprovalFormPage(userCode, user.email, pending?.clientName, pending?.scopes),
    );
  }

  @Post('oauth/device/start')
  @Public()
  async start(@Req() request: Request, @Body() body: unknown) {
    this.rateLimiter.assertWithinLimit(this.oauthRateLimitKey(request, 'device_start'), 30, 60_000);

    const parsed = deviceStartSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException({
        error: 'invalid_request',
        error_description: 'Invalid device authorization request',
        issues: parsed.error.issues,
      });
    }

    this.oauth.validateResourceIndicator(parsed.data.resource);

    const result = await this.oauth.startDeviceAuthorization({
      clientId: parsed.data.client_id,
      clientName: parsed.data.clientName ?? parsed.data.client_name,
      scopes: this.resolveScopes(parsed.data.scope, parsed.data.scopes),
    });

    return {
      device_code: result.deviceCode,
      user_code: result.userCode,
      verification_uri: result.verificationUri,
      verification_uri_complete: result.verificationUriComplete,
      expires_in: result.expiresIn,
      interval: result.interval,
    };
  }

  @Post('oauth/device/approve')
  async approve(
    @Req() request: Request,
    @CurrentUser() user: RequestUser,
    @Body() body: unknown,
    @Res() response: Response,
    @Query('user_code') userCodeFromQuery?: string,
  ) {
    this.rateLimiter.assertWithinLimit(
      this.oauthRateLimitKey(request, 'device_approve'),
      20,
      60_000,
    );

    const parsed = deviceApproveSchema.safeParse({
      ...(typeof body === 'object' && body ? body : {}),
      userCode: userCodeFromQuery ?? (body as { userCode?: string } | undefined)?.userCode,
    });
    if (!parsed.success) {
      throw new BadRequestException({
        error: 'invalid_request',
        error_description: 'Invalid approval request',
        issues: parsed.error.issues,
      });
    }

    if (!user?.id || !user.activeOrganizationId) {
      throw new BadRequestException('Missing authenticated user organization');
    }

    const result = await this.oauth.approveDeviceAuthorization({
      userCode: parsed.data.userCode,
      userId: user.id,
      organizationId: user.activeOrganizationId,
    });

    const acceptsHtml = (request.headers.accept ?? '').includes('text/html');
    if (acceptsHtml) {
      this.sendOAuthHtml(response, 200, renderApprovalSuccessPage(parsed.data.userCode));
      return;
    }

    return response.status(200).json(result);
  }

  @Post('oauth/token')
  @Public()
  async token(@Req() request: Request, @Body() body: unknown, @Res() response: Response) {
    this.rateLimiter.assertWithinLimit(this.oauthRateLimitKey(request, 'token'), 60, 60_000);
    const parsed = tokenRequestSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException({
        error: 'invalid_request',
        error_description: 'Invalid token request',
        issues: parsed.error.issues,
      });
    }

    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Pragma', 'no-cache');
    this.oauth.validateResourceIndicator(parsed.data.resource);

    if (parsed.data.grant_type === 'urn:ietf:params:oauth:grant-type:device_code') {
      const token = await this.oauth.exchangeDeviceCode({
        deviceCode: parsed.data.device_code,
      });

      return response.status(200).json({
        access_token: token.accessToken,
        token_type: token.tokenType,
        expires_in: token.expiresIn,
        refresh_token: token.refreshToken,
        scope: token.scope,
      });
    }

    if (parsed.data.grant_type === 'authorization_code') {
      const redirectUri = this.oauth.validateClientRedirect(parsed.data.redirect_uri);
      const token = await this.oauth.exchangeAuthorizationCode({
        code: parsed.data.code,
        clientId: this.oauth.normalizeClientIdentifier(parsed.data.client_id),
        redirectUri,
        codeVerifier: parsed.data.code_verifier,
      });

      return response.status(200).json({
        access_token: token.accessToken,
        token_type: token.tokenType,
        expires_in: token.expiresIn,
        refresh_token: token.refreshToken,
        scope: token.scope,
      });
    }

    const token = await this.oauth.refresh({
      refreshToken: parsed.data.refresh_token,
    });

    return response.status(200).json({
      access_token: token.accessToken,
      token_type: token.tokenType,
      expires_in: token.expiresIn,
      refresh_token: token.refreshToken,
      scope: token.scope,
    });
  }

  @Post('oauth/register')
  @Public()
  async registerClient(@Req() request: Request, @Body() body: unknown, @Res() response: Response) {
    this.rateLimiter.assertWithinLimit(this.oauthRateLimitKey(request, 'register'), 30, 60_000);
    const parsed = registerClientSchema.safeParse(body ?? {});
    if (!parsed.success) {
      return response.status(400).json({
        error: 'invalid_client_metadata',
        error_description: 'Invalid dynamic client registration payload',
      });
    }

    try {
      const registered = this.oauth.registerPublicClient({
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
    } catch (error) {
      if (error instanceof BadRequestException) {
        const payload = error.getResponse();
        if (payload && typeof payload === 'object' && 'error' in payload) {
          return response.status(400).json(payload);
        }
      }

      return response.status(400).json({
        error: 'invalid_client_metadata',
        error_description: 'Unable to register client',
      });
    }
  }

  private resolveScopes(scope: string | undefined, scopes?: string[]): string[] | undefined {
    if (scopes?.length) return scopes;
    if (!scope) return undefined;
    return scope
      .split(/\s+/)
      .map((entry) => entry.trim())
      .filter(Boolean);
  }

  private oauthRateLimitKey(request: Request, action: string): string {
    const ip = request.ip || request.socket.remoteAddress || 'unknown';
    return `mcp_oauth:${action}:${ip}`;
  }

  private withOAuthQuery(baseUrl: string, params: Record<string, string>): string {
    const url = new URL(baseUrl);
    Object.entries(params).forEach(([key, value]) => {
      url.searchParams.set(key, value);
    });
    return url.toString();
  }

  private buildLoginPath(returnTo: string): string {
    const normalized = returnTo.startsWith('/') ? returnTo : `/api/mcp/oauth/authorize`;
    return `/api/auth/login?return_to=${encodeURIComponent(normalized)}`;
  }

  private buildAuthorizeReturnPath(input: {
    response_type: 'code';
    client_id: string;
    client_name?: string;
    redirect_uri: string;
    scope?: string;
    state?: string;
    code_challenge: string;
    code_challenge_method: 'S256';
    resource?: string;
  }): string {
    const params = new URLSearchParams({
      response_type: input.response_type,
      client_id: input.client_id,
      redirect_uri: input.redirect_uri,
      code_challenge: input.code_challenge,
      code_challenge_method: input.code_challenge_method,
    });

    if (input.client_name) params.set('client_name', input.client_name);
    if (input.scope) params.set('scope', input.scope);
    if (input.state) params.set('state', input.state);
    if (input.resource) params.set('resource', input.resource);

    return `/api/mcp/oauth/authorize?${params.toString()}`;
  }

  private applyOAuthPageHeaders(response: Response): void {
    // Helmet's default CSP includes upgrade-insecure-requests, which can break
    // OAuth loopback callbacks (http://localhost:8787) used by Cursor MCP clients.
    response.setHeader('Content-Security-Policy', MCP_OAUTH_PAGE_CSP);
  }

  private acceptsHtml(request: Request): boolean {
    return (request.headers.accept ?? '').includes('text/html');
  }

  private shouldUseRedirectCompletionPage(redirectUri: string): boolean {
    try {
      const parsed = new URL(redirectUri);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return true;
      }

      return (
        parsed.protocol === 'http:' &&
        (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
      );
    } catch {
      return true;
    }
  }

  private completeOAuthRedirect(
    response: Response,
    redirectUrl: string,
    outcome: 'approved' | 'denied' = 'approved',
  ): Response {
    if (this.shouldUseRedirectCompletionPage(redirectUrl)) {
      this.sendOAuthHtml(response, 200, renderOAuthRedirectPage(redirectUrl, outcome));
      return response;
    }

    response.redirect(303, redirectUrl);
    return response;
  }

  private sendOAuthHtml(response: Response, status: number, html: string): void {
    this.applyOAuthPageHeaders(response);
    response.status(status).type('html').send(html);
  }
}
