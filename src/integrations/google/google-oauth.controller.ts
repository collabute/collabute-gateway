import { Controller, Get, Delete, Query, Req, Res, Logger, HttpStatus } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Public } from '@/common/decorators/public.decorator';
import type { RequestUser } from '@/session/types';
import { ConfigService } from '@/config/config.service';
import { GoogleCalendarService } from './google-calendar.service';
import { IntegrationCodeService } from '../common/integration-code.service';
import { GOOGLE_CALENDAR_SCOPES } from './google.types';

@Controller('api/integrations/google-calendar')
export class GoogleOAuthController {
  private readonly logger = new Logger(GoogleOAuthController.name);

  constructor(
    private readonly calendarService: GoogleCalendarService,
    private readonly integrationCodeService: IntegrationCodeService,
    private readonly configService: ConfigService,
  ) {}

  /**
   * GET /api/integrations/google-calendar/connect
   * Initiates the Google OAuth flow for users who didn't log in with Google
   *
   * Query params:
   *   code: The integration code from /api/auth/integration-code
   */
  @Get('connect')
  @Public()
  async connect(
    @Query('code') integrationCode: string | undefined,
    @Res() response: Response,
  ): Promise<void> {
    // Validate the integration code
    if (!integrationCode) {
      return response.redirect(
        'collabute://integrations/google-calendar/error?message=Missing integration code',
      );
    }

    const userId = await this.integrationCodeService.validateAndConsumeCode(
      integrationCode,
      'google-calendar',
    );

    if (!userId) {
      return response.redirect(
        'collabute://integrations/google-calendar/error?message=Invalid or expired code. Please try again.',
      );
    }

    // Check if Google OAuth is configured
    const clientId = this.configService.get('GOOGLE_CLIENT_ID');
    const clientSecret = this.configService.get('GOOGLE_CLIENT_SECRET');

    if (!clientId || !clientSecret) {
      this.logger.error(
        'Google OAuth not configured (missing GOOGLE_CLIENT_ID or GOOGLE_CLIENT_SECRET)',
      );
      return response.redirect(
        'collabute://integrations/google-calendar/error?message=Google Calendar integration is not configured',
      );
    }

    // Build Google OAuth URL
    const appUrl = this.configService.get('APP_URL') ?? 'http://localhost:8080';
    const redirectUri = `${appUrl}/api/integrations/google-calendar/callback`;

    // Store userId in state (we'll need it in the callback)
    const state = Buffer.from(JSON.stringify({ userId })).toString('base64url');

    const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    authUrl.searchParams.set('client_id', clientId);
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set(
      'scope',
      [
        GOOGLE_CALENDAR_SCOPES.CALENDAR_READONLY,
        'https://www.googleapis.com/auth/userinfo.email',
        'https://www.googleapis.com/auth/userinfo.profile',
      ].join(' '),
    );
    authUrl.searchParams.set('access_type', 'offline');
    authUrl.searchParams.set('prompt', 'consent'); // Force refresh token
    authUrl.searchParams.set('state', state);

    this.logger.log(`Redirecting user ${userId} to Google OAuth`);
    return response.redirect(authUrl.toString());
  }

  /**
   * GET /api/integrations/google-calendar/callback
   * Handles the OAuth callback from Google
   */
  @Get('callback')
  @Public()
  async callback(
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('error') error: string | undefined,
    @Res() response: Response,
  ): Promise<void> {
    // Handle OAuth errors
    if (error) {
      this.logger.error(`Google OAuth error: ${error}`);
      return response.redirect(
        `collabute://integrations/google-calendar/error?message=${encodeURIComponent(error)}`,
      );
    }

    if (!code || !state) {
      return response.redirect(
        'collabute://integrations/google-calendar/error?message=Missing authorization code or state',
      );
    }

    // Decode state to get userId
    let userId: string;
    try {
      const stateData = JSON.parse(Buffer.from(state, 'base64url').toString());
      userId = stateData.userId;
    } catch {
      return response.redirect(
        'collabute://integrations/google-calendar/error?message=Invalid state parameter',
      );
    }

    // Exchange code for tokens
    const clientId = this.configService.get('GOOGLE_CLIENT_ID');
    const clientSecret = this.configService.get('GOOGLE_CLIENT_SECRET');
    const appUrl = this.configService.get('APP_URL') ?? 'http://localhost:8080';
    const redirectUri = `${appUrl}/api/integrations/google-calendar/callback`;

    try {
      const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          code,
          client_id: clientId!,
          client_secret: clientSecret!,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
        }),
      });

      if (!tokenResponse.ok) {
        const errorText = await tokenResponse.text();
        this.logger.error(`Token exchange failed: ${errorText}`);
        return response.redirect(
          'collabute://integrations/google-calendar/error?message=Failed to exchange authorization code',
        );
      }

      const tokens = (await tokenResponse.json()) as {
        access_token: string;
        refresh_token?: string;
        expires_in: number;
        scope: string;
      };

      if (!tokens.refresh_token) {
        this.logger.error('No refresh token received from Google');
        return response.redirect(
          'collabute://integrations/google-calendar/error?message=No refresh token received. Please try again.',
        );
      }

      // Get user info from Google
      const userInfoResponse = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
        headers: {
          Authorization: `Bearer ${tokens.access_token}`,
        },
      });

      if (!userInfoResponse.ok) {
        return response.redirect(
          'collabute://integrations/google-calendar/error?message=Failed to get user info from Google',
        );
      }

      const userInfo = (await userInfoResponse.json()) as {
        id: string;
        email: string;
      };

      // Store the connection
      const expiresAt = new Date(Date.now() + tokens.expires_in * 1000);
      const scopes = tokens.scope.split(' ');

      await this.calendarService.storeConnection(
        userId,
        userInfo.email,
        userInfo.id,
        tokens.refresh_token,
        scopes,
        expiresAt,
        'direct', // Token source: direct OAuth flow
      );

      this.logger.log(`Google Calendar connected for user ${userId} (${userInfo.email})`);

      // Redirect to desktop app with success
      return response.redirect(
        `collabute://integrations/google-calendar/success?email=${encodeURIComponent(userInfo.email)}`,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      this.logger.error(`OAuth callback error: ${message}`);
      return response.redirect(
        `collabute://integrations/google-calendar/error?message=${encodeURIComponent('Failed to connect: ' + message)}`,
      );
    }
  }

  /**
   * GET /api/integrations/google-calendar/status
   * Returns the current connection status
   */
  @Get('status')
  async status(@Req() request: Request, @Res() response: Response) {
    const user = request.user as RequestUser | undefined;
    if (!user?.id) {
      return response.status(HttpStatus.UNAUTHORIZED).json({
        error: 'Unauthorized',
        message: 'Valid authentication required',
      });
    }

    const status = await this.calendarService.getConnectionStatus(user.id);
    return response.json(status);
  }

  /**
   * DELETE /api/integrations/google-calendar/disconnect
   * Disconnects the Google Calendar integration
   */
  @Delete('disconnect')
  async disconnect(@Req() request: Request, @Res() response: Response) {
    const user = request.user as RequestUser | undefined;
    if (!user?.id) {
      return response.status(HttpStatus.UNAUTHORIZED).json({
        error: 'Unauthorized',
        message: 'Valid authentication required',
      });
    }

    const success = await this.calendarService.disconnect(user.id);

    if (!success) {
      return response.status(HttpStatus.NOT_FOUND).json({
        error: 'Not found',
        message: 'No Google Calendar connection found',
      });
    }

    this.logger.log(`Google Calendar disconnected for user ${user.id}`);
    return response.json({ success: true });
  }
}
