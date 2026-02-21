import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Post,
  Req,
  Res,
  Query,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { Public } from '@/common/decorators/public.decorator';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import type { RequestUser } from '@/session/types';
import { McpOAuthService } from './mcp-oauth.service';
import { McpRateLimitService } from './mcp-rate-limit.service';

const deviceStartSchema = z.object({
  clientName: z.string().trim().min(1).max(120).optional(),
  client_name: z.string().trim().min(1).max(120).optional(),
  scopes: z.array(z.string().trim().min(1)).optional(),
  scope: z.string().trim().min(1).optional(),
});

const deviceApproveSchema = z.object({
  userCode: z.string().trim().min(4).max(32),
});

const tokenRequestSchema = z.union([
  z.object({
    grant_type: z.literal('urn:ietf:params:oauth:grant-type:device_code'),
    device_code: z.string().min(1),
  }),
  z.object({
    grant_type: z.literal('refresh_token'),
    refresh_token: z.string().min(1),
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

  @Get('oauth/device/approve')
  @Public()
  approvalPage(
    @CurrentUser() user: RequestUser | undefined,
    @Res() response: Response,
    @Query('user_code') userCodeFromQuery?: string,
  ) {
    const userCode = (userCodeFromQuery ?? '').trim().toUpperCase();

    if (!user?.id || !user.activeOrganizationId) {
      const loginPath = '/api/auth/login';
      response
        .status(401)
        .type('html')
        .send(this.renderSignInRequiredPage(userCode, loginPath));
      return;
    }

    response.status(200).type('html').send(this.renderApprovalFormPage(userCode, user.email));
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

    const result = await this.oauth.startDeviceAuthorization({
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
    this.rateLimiter.assertWithinLimit(this.oauthRateLimitKey(request, 'device_approve'), 20, 60_000);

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
      response.status(200).type('html').send(this.renderApprovalSuccessPage(parsed.data.userCode));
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

    if (response) {
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('Pragma', 'no-cache');
    }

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

  private resolveScopes(scope: string | undefined, scopes: string[] | undefined): string[] | undefined {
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

  private renderSignInRequiredPage(userCode: string, loginPath: string): string {
    const safeCode = this.escapeHtml(userCode);
    const safeLoginPath = this.escapeHtml(loginPath);
    const safeHiddenCode = this.escapeHtml(userCode);

    return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Approve Collabute MCP Access</title>
    <style>
      body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; max-width: 640px; margin: 0 auto; padding: 48px 20px; color: #111827; background: #f9fafb; }
      .card { background: white; border: 1px solid #e5e7eb; border-radius: 14px; padding: 24px; box-shadow: 0 8px 24px rgba(0,0,0,.04); }
      h1 { margin: 0 0 10px; font-size: 24px; }
      p { margin: 0 0 14px; line-height: 1.6; color: #374151; }
      code { background: #f3f4f6; border: 1px solid #e5e7eb; border-radius: 8px; padding: 2px 8px; font-size: 14px; }
      a.button { display: inline-block; padding: 10px 14px; background: #111827; color: #fff; border-radius: 10px; text-decoration: none; font-weight: 600; }
    </style>
  </head>
  <body>
    <div class="card">
      <h1>Sign in required</h1>
      <p>You need to sign in to Collabute before approving this MCP authorization request.</p>
      ${
        safeCode
          ? `<p>User code: <code>${safeCode}</code></p>`
          : '<p>Open this page with a valid <code>user_code</code> query parameter from the device flow.</p>'
      }
      <p><a class="button" href="${safeLoginPath}">Sign in to Collabute</a></p>
      ${
        safeCode
          ? `<p>After signing in, come back to this URL or re-open the verification link from your MCP client.</p>`
          : ''
      }
      <input type="hidden" value="${safeHiddenCode}" />
    </div>
  </body>
</html>`;
  }

  private renderApprovalFormPage(userCode: string, userEmail: string): string {
    const safeCode = this.escapeHtml(userCode);
    const safeEmail = this.escapeHtml(userEmail);

    return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Approve Collabute MCP Access</title>
    <style>
      body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; max-width: 640px; margin: 0 auto; padding: 48px 20px; color: #111827; background: #f9fafb; }
      .card { background: white; border: 1px solid #e5e7eb; border-radius: 14px; padding: 24px; box-shadow: 0 8px 24px rgba(0,0,0,.04); }
      h1 { margin: 0 0 10px; font-size: 24px; }
      p { margin: 0 0 14px; line-height: 1.6; color: #374151; }
      label { display: block; font-weight: 600; margin-bottom: 8px; }
      input[type="text"] { width: 100%; border: 1px solid #d1d5db; border-radius: 10px; padding: 10px 12px; font-size: 15px; margin-bottom: 14px; box-sizing: border-box; }
      button { border: 0; background: #111827; color: #fff; border-radius: 10px; padding: 11px 15px; font-size: 15px; font-weight: 600; cursor: pointer; }
      .meta { color: #6b7280; font-size: 14px; }
    </style>
  </head>
  <body>
    <div class="card">
      <h1>Approve MCP access</h1>
      <p>Signed in as <strong>${safeEmail}</strong>. Approve this device to access Collabute MCP for your current organization.</p>
      <form method="post" action="/api/mcp/oauth/device/approve">
        <label for="userCode">User code</label>
        <input id="userCode" name="userCode" type="text" value="${safeCode}" required autocomplete="off" />
        <button type="submit">Approve access</button>
      </form>
      <p class="meta">If code is missing, paste it exactly as shown in your MCP client.</p>
    </div>
  </body>
</html>`;
  }

  private renderApprovalSuccessPage(userCode: string): string {
    const safeCode = this.escapeHtml(userCode);
    return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>MCP access approved</title>
    <style>
      body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; max-width: 640px; margin: 0 auto; padding: 48px 20px; color: #111827; background: #f9fafb; }
      .card { background: white; border: 1px solid #e5e7eb; border-radius: 14px; padding: 24px; box-shadow: 0 8px 24px rgba(0,0,0,.04); }
      h1 { margin: 0 0 10px; font-size: 24px; }
      p { margin: 0 0 14px; line-height: 1.6; color: #374151; }
      code { background: #f3f4f6; border: 1px solid #e5e7eb; border-radius: 8px; padding: 2px 8px; font-size: 14px; }
    </style>
  </head>
  <body>
    <div class="card">
      <h1>Access approved</h1>
      <p>Device code <code>${safeCode}</code> is approved.</p>
      <p>Return to your MCP client and continue the token exchange step.</p>
    </div>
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
