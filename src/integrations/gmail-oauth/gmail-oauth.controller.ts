import { Controller, Get, HttpException, HttpStatus, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import { Public } from '@/core/common/decorators/public.decorator';
import type { RequestUser } from '@/identity/session/types';
import { GmailOAuthService } from './gmail-oauth.service';

@Controller('api/gmail-oauth')
export class GmailOAuthController {
  constructor(private readonly gmailOAuth: GmailOAuthService) {}

  @Get('oauth/url')
  getAuthUrl(@CurrentUser() user: RequestUser, @Query('returnTo') returnTo?: string) {
    if (returnTo !== 'web') {
      throw new HttpException('returnTo=web is required', HttpStatus.BAD_REQUEST);
    }
    this.assertDemoAccess(user);
    try {
      return this.gmailOAuth.getAuthUrl(user.id, user.email);
    } catch (error) {
      throw new HttpException(
        error instanceof Error ? error.message : 'Gmail OAuth is unavailable',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
  }

  @Get('oauth/callback')
  @Public()
  async handleCallback(
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('error') error: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    res.redirect(await this.gmailOAuth.handleCallback({ code, state, error }));
  }

  @Get('status')
  getStatus(@CurrentUser() user: RequestUser) {
    return this.gmailOAuth.getStatus(user.id, user.email);
  }

  @Get('messages')
  async listMessages(@CurrentUser() user: RequestUser) {
    this.assertDemoAccess(user);
    return { messages: await this.gmailOAuth.listDemoMessages(user.id, user.email) };
  }

  @Post('disconnect')
  async disconnect(@CurrentUser() user: RequestUser) {
    this.assertDemoAccess(user);
    await this.gmailOAuth.disconnect(user.id, user.email);
    return { success: true };
  }

  private assertDemoAccess(user: RequestUser): void {
    if (!this.gmailOAuth.isAvailableForWorkosEmail(user.email)) {
      throw new HttpException(
        'Gmail verification demo is unavailable for this WorkOS account',
        HttpStatus.FORBIDDEN,
      );
    }
  }
}
