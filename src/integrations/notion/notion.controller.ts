import { Controller, Get, HttpException, HttpStatus, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { brandPageCsp } from '@/core/brand/brand-page';
import { renderConnectionResultPage } from '@/core/brand/connection-result-page';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import { Public } from '@/core/common/decorators/public.decorator';
import type { RequestUser } from '@/identity/session/types';
import { mobileOAuthCompletionUri } from '@/integrations/shared/mobile-oauth-return.util';
import { NotionOauthService } from './notion-oauth.service';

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
        returnTo: returnTo === 'mobile' ? 'mobile' : returnTo === 'web' ? 'web' : undefined,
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
      .set('Content-Security-Policy', brandPageCsp())
      .send(
        renderConnectionResultPage({
          provider: 'Notion',
          status: result.status,
          error: result.error ?? 'unknown_error',
        }),
      );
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
