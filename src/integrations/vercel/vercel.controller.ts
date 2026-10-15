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
import { brandPageCsp, createCspNonce, escapeHtml, renderBrandPage } from '@/core/brand/brand-page';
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
    const nonce = createCspNonce();
    const html = this.renderPendingLinkPage(pendingId, status.status, status.redirectUrl, nonce);
    res.setHeader('Content-Type', 'text/html');
    res.setHeader('Content-Security-Policy', brandPageCsp(nonce));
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
    redirectUrl: string | undefined,
    scriptNonce: string,
  ): string {
    const deepLink = `collabute://integrations/vercel/claim?pendingId=${encodeURIComponent(pendingId)}`;
    const shouldAutoRedirect = initialStatus === 'claimed' && Boolean(redirectUrl);
    // JSON inside <script>: escape "<" so a value can't close the tag.
    const js = (value: unknown) => JSON.stringify(value ?? null).replace(/</g, '\\u003c');

    return renderBrandPage({
      documentTitle: 'Link Vercel',
      eyebrow: 'Vercel',
      headline: 'Link this Vercel install.',
      turn: 'Approve it in Collabute.',
      lead: '<span id="status-text">Open Collabute to approve this installation for your organization.</span>',
      content: `
        <span class="chip"><span class="chip-dot"></span><span id="status-badge">Waiting for approval</span></span>
        <div class="actions">
          <a class="btn btn-primary" href="${escapeHtml(deepLink)}">Open Collabute</a>
          <button id="close-tab" class="btn btn-ghost" type="button">Close</button>
        </div>
        <p class="footnote">This link expires after a few minutes, for security.<br />Pending ID <strong>${escapeHtml(pendingId)}</strong></p>`,
      bodyEnd: `<script nonce="${escapeHtml(scriptNonce)}">
    (function () {
      var pendingId = ${js(pendingId)};
      var redirectUrl = ${js(redirectUrl)};
      var statusBadge = document.getElementById('status-badge');
      var statusText = document.getElementById('status-text');
      document.getElementById('close-tab').addEventListener('click', function () { window.close(); });

      var COPY = {
        claimed: ['Linked', 'Installation linked. Returning to Vercel…'],
        expired: ['Expired', 'This link expired. Start the installation again from Vercel.'],
        not_found: ['Not found', 'This link wasn’t found. Start the installation again from Vercel.'],
        pending: ['Waiting for approval', 'Open Collabute to approve this installation for your organization.']
      };

      function setStatus(status, nextRedirectUrl) {
        if (nextRedirectUrl) redirectUrl = nextRedirectUrl;
        var key = COPY[status] ? status : 'pending';
        statusBadge.textContent = COPY[key][0];
        statusText.textContent = COPY[key][1];
        document.documentElement.style.setProperty('--tone', key === 'claimed' ? '#9fd8b4' : key === 'pending' ? '#b4a5f5' : '#f0a3bf');
        if (key === 'claimed' && redirectUrl) {
          setTimeout(function () { window.location.replace(redirectUrl); }, 500);
        }
      }

      async function poll() {
        try {
          var res = await fetch('/api/vercel/oauth/pending/' + encodeURIComponent(pendingId) + '/status', {
            headers: { Accept: 'application/json' }
          });
          if (res.ok) {
            var data = await res.json();
            setStatus(data.status, data.redirectUrl);
            if (data.status === 'claimed' || data.status === 'expired' || data.status === 'not_found') return;
          }
        } catch (e) {}
        setTimeout(poll, 2000);
      }

      setStatus(${js(initialStatus)}, redirectUrl);
      if (${shouldAutoRedirect ? 'false' : 'true'}) setTimeout(poll, 1000);
    })();
  </script>`,
    });
  }
}
