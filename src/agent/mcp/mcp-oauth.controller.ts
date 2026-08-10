import { BadRequestException, Body, Controller, Get, Post, Req, Res, Query } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { Public } from '@/core/common/decorators/public.decorator';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import type { RequestUser } from '@/identity/session/types';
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
        issues: parsed.error.errors,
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
        this.renderSignInRequiredPage(
          loginPath,
          parsed.data.client_name ?? parsed.data.client_id,
        ),
      );
      return;
    }

    this.sendOAuthHtml(
      response,
      200,
      this.renderAuthorizePage({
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
          this.renderOAuthErrorPage(
            'Authorization failed',
            'Your approval request was incomplete or invalid. Return to Cursor and start authentication again.',
          ),
        );
        return;
      }

      throw new BadRequestException({
        error: 'invalid_request',
        error_description: 'Invalid authorization decision request',
        issues: parsed.error.errors,
      });
    }

    const redirectUri = this.oauth.validateClientRedirect(parsed.data.redirect_uri);
    this.oauth.validateResourceIndicator(parsed.data.resource);

    if (!user?.id || !user.activeOrganizationId) {
      const loginPath = this.buildLoginPath(this.buildAuthorizeReturnPath(parsed.data));
      this.sendOAuthHtml(
        response,
        401,
        this.renderSignInRequiredPage(
          loginPath,
          parsed.data.client_name ?? parsed.data.client_id,
        ),
      );
      return;
    }

    if (parsed.data.decision === 'deny') {
      const deniedUrl = this.withOAuthQuery(redirectUri, {
        error: 'access_denied',
        ...(parsed.data.state ? { state: parsed.data.state } : {}),
      });
      return this.completeOAuthRedirect(response, deniedUrl);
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
        this.renderSignInRequiredPage(loginPath, pending?.clientName ?? 'MCP Client'),
      );
      return;
    }

    this.sendOAuthHtml(
      response,
      200,
      this.renderApprovalFormPage(userCode, user.email, pending?.clientName, pending?.scopes),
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
        issues: parsed.error.errors,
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
        issues: parsed.error.errors,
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
      this.sendOAuthHtml(response, 200, this.renderApprovalSuccessPage(parsed.data.userCode));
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
        issues: parsed.error.errors,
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

  private renderSignInRequiredPage(loginPath: string, clientName: string): string {
    const safeLoginPath = this.escapeHtml(loginPath);
    const safeClientName = this.escapeHtml(clientName);
    const body = `
      <section class="card">
        <div class="status-row">
          <span class="brand-badge">Collabute MCP</span>
          <span class="status-chip">Auth required</span>
        </div>
        <h1>Sign in required</h1>
        <p class="lead">Sign in with your Collabute account to continue OAuth authorization.</p>
        <div class="info-grid">
          <div class="info-row">
            <span class="info-label">Client</span>
            <span class="mono">${safeClientName}</span>
          </div>
          <div class="info-row">
            <span class="info-label">Access model</span>
            <span class="info-value">Org-scoped tools with explicit consent</span>
          </div>
        </div>
        <div class="actions">
          <a class="btn btn-primary" href="${safeLoginPath}">Sign in to Collabute</a>
        </div>
        <p class="footnote">After sign in, you will return here to review requested scopes.</p>
      </section>
    `;

    return this.renderPageShell('Sign in required', body);
  }

  private renderAuthorizePage(input: {
    response_type: 'code';
    client_id: string;
    client_name?: string;
    redirect_uri: string;
    scope?: string;
    state?: string;
    code_challenge: string;
    code_challenge_method: 'S256';
    resource?: string;
    user: RequestUser;
  }): string {
    const safeClient = this.escapeHtml(input.client_name ?? input.client_id);
    const safeClientId = this.escapeHtml(input.client_id);
    const safeRedirect = this.escapeHtml(input.redirect_uri);
    const safeUser = this.escapeHtml(input.user.email);
    const scopes = (input.scope ?? '')
      .split(/\s+/)
      .filter(Boolean)
      .map((s) => this.escapeHtml(s));
    const scopeBadges = this.renderScopeBadges(scopes);
    const body = `
      <section class="card">
        <div class="status-row">
          <span class="brand-badge">Collabute MCP</span>
          <span class="status-chip">Consent</span>
        </div>
        <h1>Authorize ${safeClient}</h1>
        <p class="lead">Signed in as <strong>${safeUser}</strong>.</p>
        <div class="info-grid">
          <div class="info-row">
            <span class="info-label">Client ID</span>
            <span class="mono">${safeClientId}</span>
          </div>
          <div class="info-row">
            <span class="info-label">Redirect URI</span>
            <span class="mono">${safeRedirect}</span>
          </div>
        </div>
        <p class="section-label">Requested scopes</p>
        <div class="scope-wrap">
          ${scopeBadges}
        </div>
        <p class="footnote">Access is limited to your active organization and approved scopes.</p>

        <form method="post" action="/api/mcp/oauth/authorize">
          <input type="hidden" name="decision" value="approve" />
          <input type="hidden" name="response_type" value="code" />
          <input type="hidden" name="client_id" value="${this.escapeHtml(input.client_id)}" />
          <input type="hidden" name="client_name" value="${this.escapeHtml(input.client_name ?? '')}" />
          <input type="hidden" name="redirect_uri" value="${this.escapeHtml(input.redirect_uri)}" />
          <input type="hidden" name="scope" value="${this.escapeHtml(input.scope ?? '')}" />
          <input type="hidden" name="state" value="${this.escapeHtml(input.state ?? '')}" />
          <input type="hidden" name="code_challenge" value="${this.escapeHtml(input.code_challenge)}" />
          <input type="hidden" name="code_challenge_method" value="${this.escapeHtml(input.code_challenge_method)}" />
          ${input.resource ? `<input type="hidden" name="resource" value="${this.escapeHtml(input.resource)}" />` : ''}
          <div class="actions">
            <button class="btn btn-primary" type="submit">Approve access</button>
          </div>
        </form>

        <form method="post" action="/api/mcp/oauth/authorize">
          <input type="hidden" name="decision" value="deny" />
          <input type="hidden" name="response_type" value="code" />
          <input type="hidden" name="client_id" value="${this.escapeHtml(input.client_id)}" />
          <input type="hidden" name="client_name" value="${this.escapeHtml(input.client_name ?? '')}" />
          <input type="hidden" name="redirect_uri" value="${this.escapeHtml(input.redirect_uri)}" />
          <input type="hidden" name="scope" value="${this.escapeHtml(input.scope ?? '')}" />
          <input type="hidden" name="state" value="${this.escapeHtml(input.state ?? '')}" />
          <input type="hidden" name="code_challenge" value="${this.escapeHtml(input.code_challenge)}" />
          <input type="hidden" name="code_challenge_method" value="${this.escapeHtml(input.code_challenge_method)}" />
          ${input.resource ? `<input type="hidden" name="resource" value="${this.escapeHtml(input.resource)}" />` : ''}
          <div class="actions secondary">
            <button class="btn btn-secondary" type="submit">Deny</button>
          </div>
        </form>
      </section>
    `;

    return this.renderPageShell('Authorize MCP Client', body);
  }

  private renderApprovalFormPage(
    userCode: string,
    userEmail: string,
    clientName?: string | null,
    scopes?: string[],
  ): string {
    const safeCode = this.escapeHtml(userCode);
    const safeEmail = this.escapeHtml(userEmail);
    const safeClient = this.escapeHtml(clientName || 'MCP Client');
    const scopeBadges = this.renderScopeBadges(scopes ?? []);
    const body = `
      <section class="card">
        <div class="status-row">
          <span class="brand-badge">Collabute MCP</span>
          <span class="status-chip">Device flow</span>
        </div>
        <h1>Approve MCP access</h1>
        <p class="lead">Signed in as <strong>${safeEmail}</strong>.</p>
        <div class="info-grid">
          <div class="info-row">
            <span class="info-label">Client</span>
            <span class="info-value">${safeClient}</span>
          </div>
        </div>
        <p class="section-label">Requested scopes</p>
        <div class="scope-wrap">
          ${scopeBadges}
        </div>
        <form method="post" action="/api/mcp/oauth/device/approve">
          <label class="field-label" for="userCode">User code</label>
          <input id="userCode" name="userCode" type="text" value="${safeCode}" required autocomplete="off" />
          <div class="actions">
            <button class="btn btn-primary" type="submit">Approve access</button>
          </div>
        </form>
        <p class="footnote">Access remains limited to your active organization and approved scopes.</p>
      </section>
    `;

    return this.renderPageShell('Approve Collabute MCP Access', body);
  }

  private renderApprovalSuccessPage(userCode: string): string {
    const safeCode = this.escapeHtml(userCode);
    const body = `
      <section class="card success">
        <div class="status-row">
          <span class="brand-badge">Collabute MCP</span>
          <span class="status-chip success-chip">Approved</span>
        </div>
        <h1>Access approved</h1>
        <p class="lead">Device code <span class="mono">${safeCode}</span> is now authorized.</p>
        <p class="footnote">Return to your MCP client and complete token exchange.</p>
      </section>
    `;

    return this.renderPageShell('MCP access approved', body);
  }

  private renderOAuthRedirectPage(redirectUrl: string): string {
    const safeUrl = this.escapeHtml(redirectUrl);
    const body = `
      <section class="card success">
        <div class="status-row">
          <span class="brand-badge">Collabute MCP</span>
          <span class="status-chip success-chip">Approved</span>
        </div>
        <h1>Authorization complete</h1>
        <p class="lead">Returning you to Cursor to finish connecting Collabute MCP.</p>
        <p class="footnote">
          If nothing happens in a few seconds,
          <a class="redirect-link" href="${safeUrl}">click here to continue</a>.
        </p>
        <p class="footnote">Keep Cursor open while this finishes. If connection fails, ensure port 8787 is free.</p>
      </section>
    `;

    return this.renderPageShell(
      'Authorization complete',
      body,
      `<meta http-equiv="refresh" content="0;url=${safeUrl}" />`,
    );
  }

  private renderOAuthErrorPage(title: string, message: string): string {
    const body = `
      <section class="card">
        <div class="status-row">
          <span class="brand-badge">Collabute MCP</span>
          <span class="status-chip">Error</span>
        </div>
        <h1>${this.escapeHtml(title)}</h1>
        <p class="lead">${this.escapeHtml(message)}</p>
      </section>
    `;

    return this.renderPageShell(title, body);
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

  private completeOAuthRedirect(response: Response, redirectUrl: string): Response {
    if (this.shouldUseRedirectCompletionPage(redirectUrl)) {
      this.sendOAuthHtml(response, 200, this.renderOAuthRedirectPage(redirectUrl));
      return response;
    }

    response.redirect(303, redirectUrl);
    return response;
  }

  private sendOAuthHtml(response: Response, status: number, html: string): void {
    this.applyOAuthPageHeaders(response);
    response.status(status).type('html').send(html);
  }

  private applyOAuthPageHeaders(response: Response): void {
    // Helmet's default CSP includes upgrade-insecure-requests, which can break
    // OAuth loopback callbacks (http://localhost:8787) used by Cursor MCP clients.
    response.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; base-uri 'none'; form-action 'self'; style-src 'unsafe-inline'; img-src 'self'",
    );
  }

  private renderScopeBadges(scopes: string[]): string {
    const safeScopes = scopes.filter(Boolean);
    const scopeValues = safeScopes.length ? safeScopes : ['default'];
    return scopeValues
      .map((scope) => `<span class="scope-chip mono">${this.escapeHtml(scope)}</span>`)
      .join('');
  }

  private renderPageShell(title: string, body: string, headExtra: string = ''): string {
    const safeTitle = this.escapeHtml(title);
    return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${safeTitle}</title>
    ${headExtra}
    <style>
      :root {
        --background: #1a1a1a;
        --foreground: #e7e7e7;
        --card: #232323;
        --muted: #262626;
        --muted-foreground: #a8a8a8;
        --border: #333333;
        --primary: #ffffff;
        --primary-foreground: #121212;
        --accent: #3a9ddd;
        --success: #22c55e;
        --success-bg: rgba(34, 197, 94, 0.15);
        --success-border: rgba(34, 197, 94, 0.3);
      }
      * { box-sizing: border-box; }
      html, body { margin: 0; min-height: 100%; }
      body {
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
        background:
          radial-gradient(circle at 12% 0%, rgba(58, 157, 221, 0.22), transparent 42%),
          radial-gradient(circle at 90% 100%, rgba(58, 157, 221, 0.12), transparent 36%),
          var(--background);
        color: var(--foreground);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 28px 16px;
      }
      .shell {
        width: min(760px, 100%);
        animation: card-appear 160ms ease-out;
      }
      .card {
        background: #202020;
        border: 1px solid var(--border);
        border-radius: 14px;
        padding: 22px 22px 18px;
        box-shadow:
          0 20px 40px -28px rgba(0, 0, 0, 0.8),
          0 1px 0 rgba(255, 255, 255, 0.06) inset;
      }
      .status-row {
        display: flex;
        justify-content: space-between;
        gap: 10px;
        margin-bottom: 12px;
      }
      .brand-badge,
      .status-chip {
        display: inline-flex;
        align-items: center;
        border-radius: 999px;
        padding: 5px 10px;
        font-size: 12px;
        font-weight: 600;
        border: 1px solid var(--border);
        background: var(--muted);
        color: var(--muted-foreground);
      }
      .brand-badge {
        color: var(--foreground);
        border-color: rgba(58, 157, 221, 0.34);
      }
      .success-chip {
        color: var(--success);
        background: var(--success-bg);
        border-color: var(--success-border);
      }
      h1 {
        margin: 0 0 8px;
        font-size: clamp(22px, 4vw, 30px);
        line-height: 1.2;
        letter-spacing: -0.02em;
      }
      .lead {
        margin: 0 0 14px;
        color: var(--muted-foreground);
        line-height: 1.5;
        font-size: 14px;
      }
      .info-grid {
        border: 1px solid var(--border);
        border-radius: 12px;
        background: rgba(38, 38, 38, 0.72);
        overflow: hidden;
        margin-bottom: 14px;
      }
      .info-row {
        display: flex;
        gap: 14px;
        justify-content: space-between;
        align-items: baseline;
        padding: 10px 12px;
      }
      .info-row + .info-row {
        border-top: 1px solid rgba(51, 51, 51, 0.68);
      }
      .info-label {
        color: var(--muted-foreground);
        font-size: 12px;
        font-weight: 500;
        text-transform: uppercase;
        letter-spacing: 0.05em;
      }
      .info-value {
        color: var(--foreground);
        font-size: 14px;
        text-align: right;
      }
      .section-label {
        margin: 0 0 8px;
        font-size: 12px;
        font-weight: 600;
        color: var(--muted-foreground);
        text-transform: uppercase;
        letter-spacing: 0.05em;
      }
      .scope-wrap {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        margin-bottom: 14px;
      }
      .scope-chip {
        display: inline-flex;
        align-items: center;
        padding: 6px 9px;
        border-radius: 9px;
        border: 1px solid rgba(58, 157, 221, 0.38);
        background: rgba(58, 157, 221, 0.12);
        color: var(--foreground);
        font-size: 12px;
      }
      .mono {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace;
        word-break: break-all;
      }
      .field-label {
        display: block;
        margin-bottom: 8px;
        font-size: 13px;
        font-weight: 600;
      }
      input[type="text"] {
        width: 100%;
        border: 1px solid var(--border);
        background: var(--muted);
        color: var(--foreground);
        border-radius: 10px;
        padding: 11px 12px;
        font-size: 15px;
        margin-bottom: 14px;
        outline: none;
      }
      input[type="text"]:focus {
        border-color: #4da9e3;
        box-shadow: 0 0 0 2px rgba(58, 157, 221, 0.18);
      }
      .actions {
        display: flex;
        gap: 10px;
      }
      .actions.secondary {
        margin-top: 10px;
      }
      .btn {
        width: 100%;
        border: 1px solid transparent;
        border-radius: 10px;
        padding: 11px 13px;
        font-size: 14px;
        font-weight: 600;
        cursor: pointer;
        text-decoration: none;
        text-align: center;
        transition: all 140ms ease;
      }
      .btn-primary {
        background: var(--primary);
        color: var(--primary-foreground);
      }
      .btn-primary:hover {
        background: rgba(255, 255, 255, 0.9);
      }
      .btn-secondary {
        background: transparent;
        color: var(--muted-foreground);
        border-color: var(--border);
      }
      .btn-secondary:hover {
        color: var(--foreground);
        border-color: rgba(58, 157, 221, 0.4);
        background: rgba(58, 157, 221, 0.08);
      }
      .redirect-link {
        color: var(--accent);
        text-decoration: underline;
      }
      .footnote {
        margin: 12px 0 0;
        color: #8e8e8e;
        font-size: 12px;
        line-height: 1.45;
      }
      @keyframes card-appear {
        from { opacity: 0; transform: scale(0.97) translateY(4px); }
        to { opacity: 1; transform: scale(1) translateY(0); }
      }
      @media (max-width: 640px) {
        body { padding: 18px 12px; }
        .card { padding: 18px 16px 15px; border-radius: 12px; }
        .info-row { flex-direction: column; align-items: flex-start; gap: 4px; }
        .info-value { text-align: left; }
      }
      @media (prefers-reduced-motion: reduce) {
        .shell { animation: none; }
        .btn { transition: none; }
      }
    </style>
  </head>
  <body>
    <main class="shell">${body}</main>
  </body>
</html>`;
  }

  private escapeHtml(value: string): string {
    return value
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }
}
