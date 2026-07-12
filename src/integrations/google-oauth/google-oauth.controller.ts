import {
  Controller,
  Get,
  Post,
  Body,
  Headers,
  HttpStatus,
  HttpException,
  Logger,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import { Public } from '@/core/common/decorators/public.decorator';
import { ConfigService } from '@/core/config/config.service';
import type { RequestUser } from '@/identity/session/types';
import { GoogleOAuthService } from './google-oauth.service';

interface AuthUrlRequest {
  redirectUri: string;
}

interface CallbackRequest {
  code: string;
  redirectUri: string;
  state?: string;
}

interface GetAccessTokenRequest {
  userId: string;
}

function mobileOAuthRedirect(status: 'success' | 'error', error?: string): string {
  const params = new URLSearchParams({ provider: 'google', status });
  if (error) params.set('error', error);
  return `collabute-mobile://integrations/oauth-complete?${params.toString()}`;
}

function webOAuthRedirect(
  frontendUrl: string,
  status: 'success' | 'error',
  error?: string,
): string {
  const params = new URLSearchParams({ provider: 'google', status });
  if (error) params.set('error', error);
  return `${frontendUrl.replace(/\/$/, '')}/app/integrations?${params.toString()}`;
}

@Controller('api/google-oauth')
export class GoogleOAuthController {
  private readonly logger = new Logger(GoogleOAuthController.name);

  constructor(
    private readonly googleOAuth: GoogleOAuthService,
    private readonly config: ConfigService,
  ) {}

  /**
   * POST /api/google-oauth/auth-url
   * Generate OAuth authorization URL for the current user
   * Desktop app sends the localhost redirect URI it will listen on
   */
  @Post('auth-url')
  async getAuthUrl(@CurrentUser() user: RequestUser, @Body() body: AuthUrlRequest) {
    if (!body.redirectUri) {
      throw new HttpException('redirectUri is required', HttpStatus.BAD_REQUEST);
    }

    // Validate redirect URI is localhost
    if (
      !body.redirectUri.startsWith('http://127.0.0.1:') &&
      !body.redirectUri.startsWith('http://localhost:')
    ) {
      throw new HttpException('redirectUri must be localhost', HttpStatus.BAD_REQUEST);
    }

    const { url, state } = this.googleOAuth.getAuthUrl(user.id, body.redirectUri);

    this.logger.log(`Generated auth URL for user ${user.id} with redirect ${body.redirectUri}`);

    return { url, state };
  }

  /**
   * GET /api/google-oauth/oauth/url?returnTo=mobile|web
   * Hosted OAuth URL. Callback is handled by the gateway and returns only to a
   * fixed native deep link or the configured web integrations page.
   */
  @Get('oauth/url')
  async getHostedOAuthUrl(@CurrentUser() user: RequestUser, @Query('returnTo') returnTo?: string) {
    if (returnTo !== 'mobile' && returnTo !== 'web') {
      throw new HttpException(
        'returnTo=mobile or returnTo=web is required',
        HttpStatus.BAD_REQUEST,
      );
    }

    return this.googleOAuth.getHostedAuthUrl(
      user.id,
      returnTo,
      user.activeOrganizationId ?? user.membership?.organizationId ?? undefined,
    );
  }

  @Get('oauth/callback')
  @Public()
  async handleHostedCallback(
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('error') error: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    let returnTo: 'mobile' | 'web' = 'web';
    if (state) {
      try {
        returnTo = this.googleOAuth.getHostedReturnTarget(state);
      } catch {
        res.redirect(this.hostedOAuthRedirect('web', 'error', 'expired_or_invalid_state'));
        return;
      }
    }

    if (error) {
      res.redirect(this.hostedOAuthRedirect(returnTo, 'error', error));
      return;
    }

    if (!code || !state) {
      res.redirect(this.hostedOAuthRedirect(returnTo, 'error', 'missing_params'));
      return;
    }

    try {
      const result = await this.googleOAuth.handleHostedCallback(code, state);
      res.redirect(this.hostedOAuthRedirect(result.returnTo, 'success'));
    } catch (callbackError) {
      this.logger.error('Hosted Google OAuth callback failed:', callbackError);
      const message = callbackError instanceof Error ? callbackError.message : 'callback_failed';
      res.redirect(this.hostedOAuthRedirect(returnTo, 'error', message));
    }
  }

  private hostedOAuthRedirect(
    returnTo: 'mobile' | 'web',
    status: 'success' | 'error',
    error?: string,
  ): string {
    if (returnTo === 'mobile') return mobileOAuthRedirect(status, error);
    return webOAuthRedirect(
      this.config.get('FRONTEND_URL') ?? 'http://localhost:3000',
      status,
      error,
    );
  }

  /**
   * POST /api/google-oauth/callback
   * Exchange authorization code for tokens
   */
  @Post('callback')
  async handleCallback(@CurrentUser() user: RequestUser, @Body() body: CallbackRequest) {
    if (!body.code) {
      throw new HttpException('Authorization code is required', HttpStatus.BAD_REQUEST);
    }
    if (!body.redirectUri) {
      throw new HttpException('redirectUri is required', HttpStatus.BAD_REQUEST);
    }

    try {
      // Exchange code for tokens (redirectUri must match the one used in auth request)
      const tokens = await this.googleOAuth.exchangeCode(body.code, body.redirectUri);

      let email: string | undefined;

      // User profile scopes are optional for this integration.
      // If unavailable, continue connecting with calendar read-only access.
      try {
        const userInfo = await this.googleOAuth.getUserInfo(tokens.access_token);
        email = userInfo.email;
      } catch (error) {
        this.logger.warn(
          `Google user info unavailable for user ${user.id}; continuing without email: ${error instanceof Error ? error.message : String(error)}`,
        );
      }

      // Save tokens
      await this.googleOAuth.saveTokens(user.id, tokens, email);
      void this.googleOAuth.activateMeetingServiceCalendar(
        user.id,
        user.activeOrganizationId ?? user.membership?.organizationId ?? undefined,
      );

      this.logger.log(`Successfully connected Google account for user ${user.id}`);

      return {
        success: true,
        email,
      };
    } catch (error) {
      this.logger.error(`OAuth callback failed for user ${user.id}:`, error);
      throw new HttpException('Failed to complete Google OAuth', HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  /**
   * GET /api/google-oauth/status
   * Check if user has connected Google account
   */
  @Get('status')
  async getStatus(@CurrentUser() user: RequestUser) {
    const status = await this.googleOAuth.isConnected(user.id);

    return {
      connected: status.connected,
      email: status.email,
      needsReauth: status.needsReauth ?? false,
    };
  }

  /**
   * POST /api/google-oauth/disconnect
   * Remove stored tokens
   */
  @Post('disconnect')
  async disconnect(@CurrentUser() user: RequestUser) {
    await this.googleOAuth.disconnect(user.id);

    this.logger.log(`Disconnected Google account for user ${user.id}`);

    return { success: true };
  }

  /**
   * POST /api/google-oauth/access-token
   * Internal endpoint for microservices to get access tokens
   */
  @Post('access-token')
  @Public()
  async getAccessToken(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Body() body: GetAccessTokenRequest,
  ) {
    // Validate internal service key
    const expectedKey = this.config.get('INTERNAL_SERVICE_KEY');
    if (!expectedKey || internalKey !== expectedKey) {
      throw new HttpException('Unauthorized', HttpStatus.UNAUTHORIZED);
    }

    if (!body.userId) {
      throw new HttpException('userId is required', HttpStatus.BAD_REQUEST);
    }

    try {
      const accessToken = await this.googleOAuth.getAccessToken(body.userId);

      if (!accessToken) {
        return {
          accessToken: null,
          error: 'not_connected',
        };
      }

      return { accessToken };
    } catch (error) {
      this.logger.error(`Failed to get access token for user ${body.userId}:`, error);
      throw new HttpException('Failed to get access token', HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }
}
