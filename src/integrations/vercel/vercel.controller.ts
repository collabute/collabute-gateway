import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  Param,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import { Public } from '@/core/common/decorators/public.decorator';
import { Permission } from '@/identity/permissions/permissions.constants';
import { PermissionsService } from '@/identity/permissions/permissions.service';
import { RequirePermissions } from '@/identity/permissions/permissions.guard';
import type { RequestUser } from '@/identity/session/types';
import { VercelOAuthService } from './vercel-oauth.service';
import { VercelOAuthCallbackSchema } from './vercel.types';

@Controller('api/vercel')
export class VercelController {
  constructor(
    private readonly permissionsService: PermissionsService,
    private readonly oauthService: VercelOAuthService,
  ) {}

  @Get('oauth/url')
  @RequirePermissions(Permission.INTEGRATION_CONNECT)
  async getOAuthUrl(
    @CurrentUser() user: RequestUser,
    @Query('returnTo') returnTo?: string,
  ): Promise<{ url: string }> {
    const missing = this.oauthService.getMissingConfiguration();
    if (missing.length > 0) {
      const details = missing.length > 0 ? ` Missing: ${missing.join(', ')}` : '';
      throw new BadRequestException(`Vercel integration is not configured.${details}`);
    }

    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('User must belong to an organization');
    }

    const canManage = await this.permissionsService.canManageIntegration(
      {
        userId: user.id,
        organizationId,
        role: this.userRole(user),
      },
      'vercel',
      'connect',
    );

    if (!canManage) {
      throw new ForbiddenException('You do not have permission to connect Vercel');
    }

    return {
      url: this.oauthService.getInstallUrl(organizationId, user.id, {
        returnTo: returnTo === 'mobile' ? 'mobile' : returnTo === 'web' ? 'web' : undefined,
      }),
    };
  }

  @Get('oauth/install')
  @RequirePermissions(Permission.INTEGRATION_CONNECT)
  async install(@CurrentUser() user: RequestUser, @Res() res: Response): Promise<void> {
    const { url } = await this.getOAuthUrl(user);
    res.redirect(url);
  }

  @Get('oauth/callback')
  @Public()
  async callback(
    @Query() query: Record<string, string | undefined>,
    @Res() res: Response,
  ): Promise<void> {
    const parsed = VercelOAuthCallbackSchema.safeParse(query);

    if (!parsed.success) {
      const state = typeof query.state === 'string' ? query.state : undefined;
      res.redirect(this.oauthService.resolveErrorRedirect('invalid_callback', state));
      return;
    }

    if (parsed.data.error) {
      res.redirect(this.oauthService.resolveErrorRedirect(parsed.data.error, parsed.data.state));
      return;
    }

    if (!parsed.data.code) {
      res.redirect(this.oauthService.resolveErrorRedirect('missing_code', parsed.data.state));
      return;
    }

    try {
      const metadata = {
        configurationId: parsed.data.configurationId,
        teamId: parsed.data.teamId,
        next: parsed.data.next,
        source: parsed.data.source,
        currentProjectId: parsed.data.currentProjectId,
        externalId: parsed.data['external-id'],
      };

      const result = await this.oauthService.handleCallback({
        code: parsed.data.code,
        state: parsed.data.state,
        metadata,
      });

      if (result.status === 'linked' && result.organizationId && result.installedBy) {
        await this.permissionsService.logActivity(
          {
            userId: result.installedBy,
            organizationId: result.organizationId,
            role: 'owner',
          },
          {
            action: parsed.data.state
              ? 'integration:connected'
              : 'integration:linked_from_marketplace',
            resourceType: 'integration',
            metadata: {
              integrationType: 'vercel',
              source: parsed.data.source ?? (parsed.data.state ? 'oauth' : 'marketplace'),
              configurationId: parsed.data.configurationId,
            },
          },
        );
      }

      res.redirect(result.redirectUrl);
    } catch (error) {
      const message = this.toPublicCallbackError(error);
      res.redirect(this.oauthService.resolveErrorRedirect(message, parsed.data.state));
    }
  }

  @Get('oauth/pending/:pendingId')
  @Public()
  async pendingPage(@Param('pendingId') pendingId: string, @Res() res: Response): Promise<void> {
    const status = await this.oauthService.getPendingLinkStatus(pendingId);
    const html = this.renderPendingLinkPage(pendingId, status.status, status.redirectUrl);
    res.setHeader('Content-Type', 'text/html');
    res.send(html);
  }

  @Get('oauth/pending/:pendingId/status')
  @Public()
  async pendingStatus(@Param('pendingId') pendingId: string) {
    return this.oauthService.getPendingLinkStatus(pendingId);
  }

  @Post('oauth/pending/:pendingId/claim')
  @RequirePermissions(Permission.INTEGRATION_CONNECT)
  async claimPendingLink(
    @CurrentUser() user: RequestUser,
    @Param('pendingId') pendingId: string,
  ): Promise<{ success: true; status: 'claimed' }> {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('User must belong to an organization');
    }

    const context = {
      userId: user.id,
      organizationId,
      role: this.userRole(user),
    } as const;

    const canManage = await this.permissionsService.canManageIntegration(
      context,
      'vercel',
      'connect',
    );
    if (!canManage) {
      throw new ForbiddenException('You do not have permission to link Vercel');
    }

    await this.permissionsService.logActivity(context, {
      action: 'integration:link_pending',
      resourceType: 'integration',
      metadata: { integrationType: 'vercel', pendingId },
    });

    await this.oauthService.claimPendingLink({
      pendingId,
      actorUserId: user.id,
      organizationId,
    });

    await this.permissionsService.logActivity(context, {
      action: 'integration:linked_from_marketplace',
      resourceType: 'integration',
      metadata: { integrationType: 'vercel', pendingId },
    });

    return { success: true, status: 'claimed' };
  }

  @Get('status')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async status(@CurrentUser() user: RequestUser) {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('User must belong to an organization');
    }

    const canUse = await this.permissionsService.canUseIntegration(
      {
        userId: user.id,
        organizationId,
        role: this.userRole(user),
      },
      'vercel',
    );

    if (!canUse) {
      await this.permissionsService
        .logActivity(
          {
            userId: user.id,
            organizationId,
            role: this.userRole(user),
          },
          {
            action: 'integration:tool_access_denied',
            resourceType: 'integration',
            metadata: { integrationType: 'vercel' },
          },
        )
        .catch(() => undefined);
      throw new ForbiddenException('You do not have access to the Vercel integration');
    }

    return this.oauthService.getStatus(organizationId);
  }

  @Post('disconnect')
  @RequirePermissions(Permission.INTEGRATION_DISCONNECT)
  async disconnect(@CurrentUser() user: RequestUser): Promise<{ success: true }> {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('User must belong to an organization');
    }

    await this.oauthService.disconnect(organizationId);

    await this.permissionsService.logActivity(
      {
        userId: user.id,
        organizationId,
        role: this.userRole(user),
      },
      {
        action: 'integration:disconnected',
        resourceType: 'integration',
        metadata: { integrationType: 'vercel' },
      },
    );

    return { success: true };
  }

  private toPublicCallbackError(error: unknown): string {
    if (!(error instanceof Error)) {
      return 'OAuth callback failed';
    }

    if (error.message.startsWith('Failed query:')) {
      return 'Failed to save Vercel connection. Start the install flow again from this Collabute workspace.';
    }

    return error.message;
  }

  private userRole(user: RequestUser): 'member' | 'pm' | 'admin' | 'owner' {
    return (user.membership?.role ?? 'member') as 'member' | 'pm' | 'admin' | 'owner';
  }

  private renderPendingLinkPage(
    pendingId: string,
    initialStatus: 'pending' | 'claimed' | 'expired' | 'not_found',
    redirectUrl?: string,
  ): string {
    const escapedPendingId = this.escapeHtml(pendingId);
    const safePendingId = encodeURIComponent(pendingId);
    const deepLink = `collabute://integrations/vercel/claim?pendingId=${safePendingId}`;
    const initialStatusLabel =
      initialStatus === 'claimed'
        ? 'Linked'
        : initialStatus === 'expired'
          ? 'Expired'
          : initialStatus === 'not_found'
            ? 'Not Found'
            : 'Pending';

    const shouldAutoRedirect = initialStatus === 'claimed' && Boolean(redirectUrl);
    const safeRedirectJs = redirectUrl ? JSON.stringify(redirectUrl) : 'null';

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Link Vercel to Collabute</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      background: #121212;
      color: #f5f5f5;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
    }
    .card {
      width: 100%;
      max-width: 480px;
      background: #1b1c1d;
      border: 1px solid #2a2a2a;
      border-radius: 12px;
      overflow: hidden;
    }
    .content { padding: 24px; }
    .title { margin: 0 0 8px; font-size: 22px; font-weight: 700; }
    .desc { margin: 0 0 16px; color: #a3a3a3; line-height: 1.55; }
    .row { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
    .badge {
      font-size: 12px;
      padding: 4px 8px;
      border-radius: 9999px;
      border: 1px solid #3a3a3a;
      background: #222;
      color: #d4d4d4;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      font-weight: 600;
    }
    .id {
      margin-top: 14px;
      font-size: 12px;
      color: #737373;
      word-break: break-all;
    }
    .actions {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 10px;
      margin-top: 18px;
    }
    .button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      border: 1px solid #2f2f2f;
      border-radius: 10px;
      padding: 10px 14px;
      text-decoration: none;
      color: #f5f5f5;
      font-weight: 600;
      font-size: 14px;
      cursor: pointer;
      background: #1f1f1f;
    }
    .button.primary {
      background: #ffffff;
      color: #111111;
      border-color: #ffffff;
    }
    .hint {
      margin-top: 14px;
      font-size: 13px;
      color: #8c8c8c;
      line-height: 1.5;
    }
    .footer {
      border-top: 1px solid #2a2a2a;
      padding: 12px 18px;
      font-size: 12px;
      color: #737373;
      background: #171717;
    }
  </style>
</head>
<body>
  <main class="card">
    <section class="content">
      <div class="row">
        <h1 class="title">Link Vercel Installation</h1>
        <span id="status-badge" class="badge">${initialStatusLabel}</span>
      </div>
      <p id="status-text" class="desc">
        Open Collabute to approve this installation link for your organization.
      </p>
      <div class="actions">
        <a class="button primary" href="${deepLink}">Open Collabute</a>
        <button class="button" onclick="window.close()">Close</button>
      </div>
      <p class="hint">This link expires after a short time for security.</p>
      <p class="id">Pending ID: ${escapedPendingId}</p>
    </section>
    <section class="footer">Collabute Vercel Integration</section>
  </main>

  <script>
    (function () {
      const pendingId = ${JSON.stringify(pendingId)};
      const statusBadge = document.getElementById('status-badge');
      const statusText = document.getElementById('status-text');
      let redirectUrl = ${safeRedirectJs};

      function setStatus(status, nextRedirectUrl) {
        if (nextRedirectUrl) redirectUrl = nextRedirectUrl;
        const normalized = String(status || 'pending');
        const label = normalized === 'claimed'
          ? 'Linked'
          : normalized === 'expired'
            ? 'Expired'
            : normalized === 'not_found'
              ? 'Not Found'
              : 'Pending';
        statusBadge.textContent = label;

        if (normalized === 'claimed') {
          statusText.textContent = 'Installation linked successfully. Returning to Vercel...';
          if (redirectUrl) {
            setTimeout(function () { window.location.replace(redirectUrl); }, 500);
          }
        } else if (normalized === 'expired') {
          statusText.textContent = 'This pending link expired. Restart the installation flow.';
        } else if (normalized === 'not_found') {
          statusText.textContent = 'Pending link not found. Restart the installation flow.';
        } else {
          statusText.textContent = 'Open Collabute to approve this installation link for your organization.';
        }
      }

      async function poll() {
        try {
          const res = await fetch('/api/vercel/oauth/pending/' + encodeURIComponent(pendingId) + '/status', {
            headers: { 'Accept': 'application/json' }
          });
          if (!res.ok) return;
          const data = await res.json();
          setStatus(data.status, data.redirectUrl);
          if (data.status === 'claimed' || data.status === 'expired' || data.status === 'not_found') {
            return;
          }
        } catch {}
        setTimeout(poll, 2000);
      }

      setStatus(${JSON.stringify(initialStatus)}, redirectUrl);
      if (!${shouldAutoRedirect ? 'true' : 'false'}) {
        setTimeout(poll, 1000);
      } else if (redirectUrl) {
        window.location.replace(redirectUrl);
      }
    })();
  </script>
</body>
</html>`;
  }

  private escapeHtml(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
}
