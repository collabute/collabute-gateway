import {
  Controller,
  Get,
  Post,
  Body,
  Req,
  Res,
  Headers,
  Logger,
  HttpStatus,
  Inject,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { ConfigService } from '@/config/config.service';
import { Public } from '@/common/decorators/public.decorator';
import {
  SESSION_VALIDATOR,
  type ISessionValidator,
} from '@/session/interfaces/session-validator.interface';

interface ValidateTokenRequest {
  token: string;
}

interface ValidateTokenResponse {
  userId: string;
  organizationId: string | null;
}

interface WorkOSOrganizationMembership {
  id: string;
  user_id: string;
  organization_id: string;
  role: { slug: string };
  status: string;
}

@Controller('api/auth')
export class AuthController {
  private readonly logger = new Logger(AuthController.name);

  constructor(private readonly configService: ConfigService) {}

  /**
   * GET /api/auth/session
   * Returns current user session info
   * Used by desktop app to validate stored tokens
   * Validates JWT token with WorkOS directly (no database lookup)
   */
  @Get('session')
  @Public()
  async getSession(@Req() request: Request, @Res() response: Response) {
    const authHeader = request.headers.authorization;

    if (!authHeader?.startsWith('Bearer ')) {
      return response.status(HttpStatus.UNAUTHORIZED).json({
        error: 'Unauthorized',
        message: 'No token provided',
      });
    }

    const token = authHeader.slice(7);

    try {
      // Validate token with WorkOS by fetching current user
      const userResponse = await fetch('https://api.workos.com/user_management/users/me', {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });

      if (!userResponse.ok) {
        this.logger.warn(`Token validation failed: ${userResponse.status}`);
        return response.status(HttpStatus.UNAUTHORIZED).json({
          error: 'Unauthorized',
          message: 'Invalid or expired token',
        });
      }

      const userData = (await userResponse.json()) as {
        id: string;
        email: string;
        first_name: string | null;
        last_name: string | null;
      };

      this.logger.log(`Session validated for: ${userData.email}`);

      return response.json({
        user: {
          id: userData.id,
          email: userData.email,
          name: [userData.first_name, userData.last_name].filter(Boolean).join(' ') || null,
          organizationId: null,
        },
      });
    } catch (error) {
      this.logger.error('Session validation error:', error);
      return response.status(HttpStatus.UNAUTHORIZED).json({
        error: 'Unauthorized',
        message: 'Token validation failed',
      });
    }
  }

  /**
   * GET /api/auth/session/refresh
   * Refresh the current session
   */
  @Get('session/refresh')
  @Public()
  async refreshSession(@Req() request: Request, @Res() response: Response) {
    // For now, just validate the current token
    // WorkOS access tokens are typically long-lived
    return this.getSession(request, response);
  }

  /**
   * GET /api/auth/desktop/login
   * Redirects desktop app to WorkOS AuthKit login
   */
  @Get('desktop/login')
  @Public()
  async desktopLogin(@Res() response: Response) {
    const workosClientId = this.configService.get('WORKOS_CLIENT_ID');
    const appUrl = this.configService.get('APP_URL') ?? 'http://localhost:8080';
    const redirectUri = `${appUrl}/api/auth/desktop/callback`;

    if (!workosClientId) {
      this.logger.error('WORKOS_CLIENT_ID not configured');
      return response.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
        error: 'Configuration error',
        message: 'Authentication not configured',
      });
    }

    // Redirect to WorkOS AuthKit
    const authUrl = new URL('https://api.workos.com/user_management/authorize');
    authUrl.searchParams.set('client_id', workosClientId);
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('provider', 'authkit');

    this.logger.log(`Desktop login redirect to: ${authUrl.toString()}`);
    return response.redirect(authUrl.toString());
  }

  /**
   * GET /api/auth/desktop/callback
   * Handles OAuth callback from WorkOS and redirects to desktop app
   */
  @Get('desktop/callback')
  @Public()
  async desktopCallback(@Req() request: Request, @Res() response: Response) {
    const { code, error, error_description } = request.query;

    if (error) {
      this.logger.error(`Desktop auth error: ${error} - ${error_description}`);
      const errorUrl = `collabute://auth/callback?error=${error}&message=${encodeURIComponent(String(error_description || 'Authentication failed'))}`;
      return response.redirect(errorUrl);
    }

    if (!code) {
      const errorUrl =
        'collabute://auth/callback?error=no_code&message=No authorization code received';
      return response.redirect(errorUrl);
    }

    try {
      // Exchange code for token using WorkOS
      const workosClientId = this.configService.get('WORKOS_CLIENT_ID');
      const workosApiKey = this.configService.get('WORKOS_API_KEY');
      const appUrl = this.configService.get('APP_URL') ?? 'http://localhost:8080';
      const redirectUri = `${appUrl}/api/auth/desktop/callback`;

      const tokenResponse = await fetch('https://api.workos.com/user_management/authenticate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          client_id: workosClientId,
          client_secret: workosApiKey,
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
        }),
      });

      if (!tokenResponse.ok) {
        const errorData = await tokenResponse.text();
        this.logger.error(`WorkOS token exchange failed: ${errorData}`);
        const errorUrl =
          'collabute://auth/callback?error=token_exchange_failed&message=Failed to authenticate';
        return response.redirect(errorUrl);
      }

      const tokenData = (await tokenResponse.json()) as {
        access_token: string;
        refresh_token?: string;
        user: {
          id: string;
          email: string;
          first_name: string | null;
          last_name: string | null;
        };
      };

      this.logger.debug(`WorkOS auth response keys: ${Object.keys(tokenData).join(', ')}`);
      this.logger.debug(`Access token (first 30): ${tokenData.access_token?.substring(0, 30)}...`);

      // Encode user info for desktop app
      const userInfo = {
        id: tokenData.user.id,
        email: tokenData.user.email,
        name:
          [tokenData.user.first_name, tokenData.user.last_name].filter(Boolean).join(' ') || null,
        organizationId: null, // Will be fetched separately
      };

      const encodedUser = Buffer.from(JSON.stringify(userInfo)).toString('base64url');

      // Redirect to desktop app with token
      const successUrl = `collabute://auth/callback?token=${tokenData.access_token}&user=${encodedUser}`;
      this.logger.log(`Desktop auth success for: ${userInfo.email}`);
      return response.redirect(successUrl);
    } catch (err) {
      this.logger.error('Desktop callback error:', err);
      const errorUrl =
        'collabute://auth/callback?error=callback_failed&message=Authentication callback failed';
      return response.redirect(errorUrl);
    }
  }

  /**
   * GET /api/auth/logout
   * Logs out the current user (for API clients)
   */
  @Get('logout')
  @Public()
  async logout(@Res() response: Response) {
    // For desktop apps, just acknowledge the logout
    return response.json({ success: true });
  }
}
