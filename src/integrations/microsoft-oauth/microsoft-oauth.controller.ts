import {
  Body,
  Controller,
  Get,
  Headers,
  HttpException,
  HttpStatus,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import { Public } from '@/core/common/decorators/public.decorator';
import { ConfigService } from '@/core/config/config.service';
import type { RequestUser } from '@/identity/session/types';
import { MicrosoftOAuthService } from './microsoft-oauth.service';

interface GetAccessTokenRequest {
  userId: string;
}

interface AuthUrlRequest {
  returnUri?: string;
}

function isAllowedDesktopReturnUri(returnUri: string): boolean {
  try {
    const parsed = new URL(returnUri);
    const isCollabuteScheme =
      parsed.protocol === 'collabute:' || /^collabute-[a-z0-9-]+:$/.test(parsed.protocol);
    return (
      isCollabuteScheme &&
      parsed.host === 'integrations' &&
      parsed.pathname === '/outlook/complete'
    );
  } catch {
    return false;
  }
}

@Controller('api/microsoft-oauth')
export class MicrosoftOAuthController {
  constructor(
    private readonly microsoftOAuth: MicrosoftOAuthService,
    private readonly config: ConfigService,
  ) {}

  @Post('auth-url')
  async getAuthUrl(@CurrentUser() user: RequestUser, @Body() body: AuthUrlRequest = {}) {
    const configurationError = this.microsoftOAuth.getConfigurationError();
    if (configurationError) {
      throw new HttpException(configurationError, HttpStatus.SERVICE_UNAVAILABLE);
    }

    const returnUri = body?.returnUri;
    if (returnUri && !isAllowedDesktopReturnUri(returnUri)) {
      throw new HttpException('returnUri is not allowed', HttpStatus.BAD_REQUEST);
    }

    return this.microsoftOAuth.getAuthUrl(
      user.id,
      user.activeOrganizationId ?? user.membership?.organizationId ?? undefined,
      returnUri,
    );
  }

  @Get('oauth/url')
  async getHostedOAuthUrl(@CurrentUser() user: RequestUser, @Query('returnTo') returnTo?: string) {
    if (returnTo !== 'mobile' && returnTo !== 'web') {
      throw new HttpException(
        'returnTo=mobile or returnTo=web is required',
        HttpStatus.BAD_REQUEST,
      );
    }

    const configurationError = this.microsoftOAuth.getConfigurationError();
    if (configurationError) {
      throw new HttpException(configurationError, HttpStatus.SERVICE_UNAVAILABLE);
    }

    const organizationId =
      user.activeOrganizationId ?? user.membership?.organizationId ?? undefined;
    return returnTo === 'web'
      ? this.microsoftOAuth.getWebAuthUrl(user.id, organizationId)
      : this.microsoftOAuth.getMobileAuthUrl(user.id, organizationId);
  }

  @Get('oauth/callback')
  @Public()
  async handleOAuthCallback(
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('error') error: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    res.redirect(await this.microsoftOAuth.handleOAuthCallback({ code, state, error }));
  }

  @Post('callback')
  handleCallback() {
    throw new HttpException('Use /api/microsoft-oauth/oauth/callback', HttpStatus.GONE);
  }

  @Get('status')
  async getStatus(@CurrentUser() user: RequestUser) {
    const status = await this.microsoftOAuth.isConnected(user.id);
    return {
      connected: status.connected,
      email: status.email,
      needsReauth: status.needsReauth ?? false,
    };
  }

  @Post('disconnect')
  async disconnect(@CurrentUser() user: RequestUser) {
    await this.microsoftOAuth.disconnect(user.id);
    return { success: true };
  }

  @Post('access-token')
  @Public()
  async getAccessToken(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Body() body: GetAccessTokenRequest,
  ) {
    const expectedKey = this.config.get('INTERNAL_SERVICE_KEY');
    if (!expectedKey || internalKey !== expectedKey) {
      throw new HttpException('Unauthorized', HttpStatus.UNAUTHORIZED);
    }

    if (!body.userId) {
      throw new HttpException('userId is required', HttpStatus.BAD_REQUEST);
    }

    const accessToken = await this.microsoftOAuth.getAccessToken(body.userId);
    if (!accessToken) {
      return { accessToken: null, error: 'not_connected' };
    }

    return { accessToken };
  }
}
