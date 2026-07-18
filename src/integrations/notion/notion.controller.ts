import { Controller, Get, HttpException, HttpStatus, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import { Public } from '@/core/common/decorators/public.decorator';
import type { RequestUser } from '@/identity/session/types';
import { mobileOAuthCompletionUri } from '@/integrations/shared/mobile-oauth-return.util';
import { NotionOauthService } from './notion-oauth.service';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function callbackHtml(status: 'success' | 'error', error?: string): string {
  const heading = status === 'success' ? 'Notion connected' : 'Connection failed';
  const detail =
    status === 'success'
      ? 'You can close this window and return to Collabute.'
      : `Something went wrong (${escapeHtml(error ?? 'unknown_error')}). Close this window and try again from Collabute.`;
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>${heading}</title>
    <style>
      body { font-family: -apple-system, system-ui, sans-serif; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; background: #101014; color: #f4f4f5; }
      .card { text-align: center; max-width: 360px; padding: 32px; }
      h1 { font-size: 20px; margin-bottom: 8px; }
      p { font-size: 14px; color: #a1a1aa; line-height: 1.5; }
    </style>
  </head>
  <body>
    <div class="card">
      <h1>${heading}</h1>
      <p>${detail}</p>
    </div>
  </body>
</html>`;
}

@Controller('api/notion')
export class NotionController {
  constructor(private readonly notionOauth: NotionOauthService) {}

  @Get('oauth/url')
  async getOauthUrl(@CurrentUser() user: RequestUser, @Query('returnTo') returnTo?: string) {
    const configurationError = this.notionOauth.getConfigurationError();
    if (configurationError) {
      throw new HttpException(configurationError, HttpStatus.SERVICE_UNAVAILABLE);
    }

    return this.notionOauth.createAuthorizationUrl(
      user.id,
      user.activeOrganizationId ?? user.membership?.organizationId ?? undefined,
      {
        returnTo:
          returnTo === 'mobile' ? 'mobile' : returnTo === 'web' ? 'web' : undefined,
      },
    );
  }

  @Get('oauth/callback')
  @Public()
  async handleOauthCallback(
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('error') error: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const result = await this.notionOauth.handleCallback({ code, state, error });
    if (result.returnTo === 'mobile') {
      res.redirect(mobileOAuthCompletionUri('notion', result.status, result.error));
      return;
    }
    if (result.returnTo === 'web') {
      res.redirect(this.notionOauth.getWebCallbackUrl(result.status, result.error));
      return;
    }
    res
      .status(result.status === 'success' ? HttpStatus.OK : HttpStatus.BAD_REQUEST)
      .type('html')
      .send(callbackHtml(result.status, result.error));
  }

  @Get('status')
  async getStatus(@CurrentUser() user: RequestUser) {
    return this.notionOauth.getStatus(user.id);
  }

  @Post('disconnect')
  async disconnect(@CurrentUser() user: RequestUser) {
    await this.notionOauth.disconnect(user.id);
    return { success: true };
  }
}
