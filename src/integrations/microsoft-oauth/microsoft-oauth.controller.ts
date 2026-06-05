import {
  Body,
  Controller,
  Get,
  Headers,
  HttpException,
  HttpStatus,
  Logger,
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

interface AuthUrlRequest {
  redirectUri: string;
}

interface CallbackRequest {
  code: string;
  redirectUri: string;
}

interface GetAccessTokenRequest {
  userId: string;
}

function mobileOAuthRedirect(status: 'success' | 'error', error?: string): string {
  const params = new URLSearchParams({ provider: 'microsoft', status });
  if (error) params.set('error', error);
  return `collabute-mobile://integrations/oauth-complete?${params.toString()}`;
}

@Controller('api/microsoft-oauth')
export class MicrosoftOAuthController {
  private readonly logger = new Logger(MicrosoftOAuthController.name);

  constructor(
    private readonly microsoftOAuth: MicrosoftOAuthService,
    private readonly config: ConfigService,
  ) {}

  @Post('auth-url')
  async getAuthUrl(@CurrentUser() user: RequestUser, @Body() body: AuthUrlRequest) {
    if (!body.redirectUri) {
      throw new HttpException('redirectUri is required', HttpStatus.BAD_REQUEST);
    }

    if (
      !body.redirectUri.startsWith('http://127.0.0.1:') &&
      !body.redirectUri.startsWith('http://localhost:')
    ) {
      throw new HttpException('redirectUri must be localhost', HttpStatus.BAD_REQUEST);
    }

    const configurationError = this.microsoftOAuth.getConfigurationError();
    if (configurationError) {
      throw new HttpException(configurationError, HttpStatus.SERVICE_UNAVAILABLE);
    }

    return this.microsoftOAuth.getAuthUrl(user.id, body.redirectUri);
  }

  @Get('oauth/url')
  async getMobileOAuthUrl(
    @CurrentUser() user: RequestUser,
    @Query('returnTo') returnTo?: string,
  ) {
    if (returnTo !== 'mobile') {
      throw new HttpException('returnTo=mobile is required', HttpStatus.BAD_REQUEST);
    }

    const configurationError = this.microsoftOAuth.getConfigurationError();
    if (configurationError) {
      throw new HttpException(configurationError, HttpStatus.SERVICE_UNAVAILABLE);
    }

    return this.microsoftOAuth.getMobileAuthUrl(user.id);
  }

  @Get('oauth/callback')
  @Public()
  async handleMobileCallback(
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('error') error: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    if (error) {
      res.redirect(mobileOAuthRedirect('error', error));
      return;
    }

    if (!code || !state) {
      res.redirect(mobileOAuthRedirect('error', 'missing_params'));
      return;
    }

    try {
      await this.microsoftOAuth.handleMobileCallback(code, state);
      res.redirect(mobileOAuthRedirect('success'));
    } catch (callbackError) {
      this.logger.error('Mobile Microsoft OAuth callback failed:', callbackError);
      const message = callbackError instanceof Error ? callbackError.message : 'callback_failed';
      res.redirect(mobileOAuthRedirect('error', message));
    }
  }

  @Post('callback')
  async handleCallback(@CurrentUser() user: RequestUser, @Body() body: CallbackRequest) {
    if (!body.code) {
      throw new HttpException('Authorization code is required', HttpStatus.BAD_REQUEST);
    }
    if (!body.redirectUri) {
      throw new HttpException('redirectUri is required', HttpStatus.BAD_REQUEST);
    }

    try {
      const tokens = await this.microsoftOAuth.exchangeCode(body.code, body.redirectUri);
      const email = await this.microsoftOAuth
        .getUserInfo(tokens.access_token)
        .then((profile) => profile.mail ?? profile.userPrincipalName ?? undefined)
        .catch((error: unknown) => {
          this.logger.warn(
            `Microsoft user info unavailable for user ${user.id}; continuing without email: ${error instanceof Error ? error.message : String(error)}`,
          );
          return undefined;
        });

      await this.microsoftOAuth.saveTokens(user.id, tokens, email);
      void this.microsoftOAuth.activateMeetingServiceCalendar(
        user.id,
        user.activeOrganizationId ?? user.membership?.organizationId ?? undefined,
      );

      return { success: true, email };
    } catch (error) {
      this.logger.error(`Microsoft OAuth callback failed for user ${user.id}:`, error);
      throw new HttpException(
        'Failed to complete Microsoft OAuth',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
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
