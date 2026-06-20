import {
  Controller,
  Post,
  Get,
  Body,
  Headers,
  Logger,
  HttpStatus,
  HttpException,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { WorkOS } from '@workos-inc/node';
import { ConfigService } from '@/core/config/config.service';
import { Public } from '@/core/common/decorators/public.decorator';

interface GetWidgetTokenRequest {
  userId?: string;
  organizationId?: string;
}

interface GetWidgetTokenResponse {
  token: string;
  organizationId?: string;
}

interface GetWidgetTokenErrorResponse {
  error: string;
  code: 'NO_ORGANIZATION' | 'INVALID_TOKEN' | 'TOKEN_EXPIRED' | 'REAUTH_REQUIRED' | 'UNKNOWN';
  message: string;
  organizationId?: string;
}

interface GetPipesAccessTokenRequest {
  userId: string;
  organizationId?: string;
  provider: string; // e.g., 'google_calendar'
}

interface GetPipesAccessTokenResponse {
  accessToken: string | null;
  error?: string;
  requiresReauth?: boolean;
}

@Controller('api/widgets')
export class WidgetsController {
  private readonly logger = new Logger(WidgetsController.name);
  private readonly workos: WorkOS;

  constructor(private readonly configService: ConfigService) {
    this.workos = new WorkOS(this.configService.get('WORKOS_API_KEY'));
  }

  /**
   * POST /api/widgets/token
   * Validates and returns the access token for the Pipes widget
   *
   * The desktop app calls this endpoint with a valid access token,
   * and receives back the same token (after validation) to pass to the <Pipes /> component.
   *
   * The Pipes widget uses the user's access token directly to communicate with WorkOS APIs.
   *
   * IMPORTANT: The Pipes widget currently requires the user to be in an organization.
   * If the user has no organization, this endpoint returns a NO_ORGANIZATION error.
   */
  @Post('token')
  @Public()
  async getWidgetToken(
    @Headers('authorization') authHeader: string | undefined,
    @Body() body: GetWidgetTokenRequest,
  ): Promise<GetWidgetTokenResponse | GetWidgetTokenErrorResponse> {
    // Validate authorization header
    if (!authHeader?.startsWith('Bearer ')) {
      throw new HttpException('Unauthorized', HttpStatus.UNAUTHORIZED);
    }

    const accessToken = authHeader.slice(7);

    // Validate the access token with WorkOS
    const user = await this.validateAccessToken(accessToken);

    if (!user) {
      return {
        error: 'INVALID_TOKEN',
        code: 'INVALID_TOKEN',
        message: 'Invalid or expired token. Please sign in again.',
      };
    }

    // Ensure the userId in the request matches the authenticated user (if provided)
    if (body.userId && body.userId !== user.id) {
      this.logger.warn(`User ID mismatch: requested ${body.userId}, authenticated ${user.id}`);
      throw new HttpException('User ID mismatch', HttpStatus.FORBIDDEN);
    }

    // Check if user has an organization - required for Pipes widget
    if (!user.organizationId) {
      this.logger.warn(
        `User ${user.id} (${user.email}) has no organization - Pipes widget requires organization membership`,
      );
      return {
        error: 'NO_ORGANIZATION',
        code: 'NO_ORGANIZATION',
        message:
          'Calendar integration requires organization membership. Please contact support to set up your organization.',
      };
    }

    // Check if the JWT token has org_id - if not, user needs to re-authenticate
    // The Pipes widget requires org_id to be in the JWT token
    const tokenParts = accessToken.split('.');
    if (tokenParts.length === 3) {
      const payloadBase64 = tokenParts[1].replace(/-/g, '+').replace(/_/g, '/');
      const payload = JSON.parse(Buffer.from(payloadBase64, 'base64').toString('utf-8')) as {
        org_id?: string;
      };

      if (!payload.org_id) {
        this.logger.warn(
          `User ${user.id} token missing org_id - needs re-authentication with organization context`,
        );
        return {
          error: 'REAUTH_REQUIRED',
          code: 'REAUTH_REQUIRED' as const,
          message: 'Please sign out and sign in again to enable calendar integration.',
          organizationId: user.organizationId,
        };
      }
    }

    this.logger.log(
      `Validated access token for user ${user.id} (${user.email}), org: ${user.organizationId}`,
    );

    // Return the same access token - the Pipes widget uses it directly
    return { token: accessToken, organizationId: user.organizationId };
  }

  /**
   * POST /api/widgets/internal/access-token
   * Internal endpoint for microservices to get Pipes access tokens
   *
   * This is used by meeting-service to get Google Calendar access tokens
   * for background sync operations.
   */
  @Post('internal/access-token')
  @Public()
  async getPipesAccessToken(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Body() body: GetPipesAccessTokenRequest,
  ): Promise<GetPipesAccessTokenResponse> {
    // Validate internal service key
    const expectedKey = this.configService.get('INTERNAL_SERVICE_KEY');
    if (!expectedKey || internalKey !== expectedKey) {
      throw new HttpException('Unauthorized', HttpStatus.UNAUTHORIZED);
    }

    if (!body.userId || !body.provider) {
      throw new HttpException('userId and provider are required', HttpStatus.BAD_REQUEST);
    }

    try {
      this.logger.debug(
        `Requesting Pipes token: userId=${body.userId}, orgId=${body.organizationId ?? 'none'}, provider=${body.provider}`,
      );

      // Try with organizationId first if provided, then without
      // WorkOS Pipes connections can be user-scoped or org-scoped
      let result = await this.workos.pipes.getAccessToken({
        userId: body.userId,
        organizationId: body.organizationId,
        provider: body.provider,
      });

      this.logger.debug(
        `Pipes result (with org): active=${result.active}, error=${!result.active ? result.error : 'none'}`,
      );

      // If not active with org, try without org (user-level connection)
      if (!result.active && body.organizationId) {
        this.logger.debug('Trying without organizationId...');
        result = await this.workos.pipes.getAccessToken({
          userId: body.userId,
          provider: body.provider,
        });
        this.logger.debug(
          `Pipes result (no org): active=${result.active}, error=${!result.active ? result.error : 'none'}`,
        );
      }

      // Check if connection is active
      if (!result.active) {
        // Connection is not active - user needs to connect or reauthorize
        this.logger.warn(
          `Pipes connection not active for user ${body.userId}, org ${body.organizationId ?? 'none'}: ${result.error}`,
        );
        return {
          accessToken: null,
          error: result.error,
          requiresReauth: result.error === 'needs_reauthorization',
        };
      }

      // Connection is active, we have an access token
      const token = result.accessToken;

      // Check for missing scopes
      if (token.missingScopes && token.missingScopes.length > 0) {
        this.logger.warn(
          `Missing scopes for user ${body.userId}: ${token.missingScopes.join(', ')}`,
        );
      }

      return {
        accessToken: token.accessToken,
      };
    } catch (error) {
      this.logger.error(`Failed to get Pipes access token for user ${body.userId}:`, error);

      // Check if it's a "not found" error (user hasn't connected)
      const errorMessage = error instanceof Error ? error.message : String(error);
      if (errorMessage.includes('not found') || errorMessage.includes('404')) {
        return {
          accessToken: null,
          error: 'not_connected',
        };
      }

      throw new HttpException('Failed to get access token', HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  /**
   * GET /api/widgets/pipes-status
   * Debug endpoint to check Pipes connection status for the current user
   */
  @Get('pipes-status')
  async getPipesStatus(@Req() request: Request) {
    const authHeader = request.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
      throw new HttpException('Unauthorized', HttpStatus.UNAUTHORIZED);
    }

    const accessToken = authHeader.slice(7);
    const user = await this.validateAccessToken(accessToken);

    if (!user) {
      throw new HttpException('Invalid token', HttpStatus.UNAUTHORIZED);
    }

    const providers = ['google_calendar', 'outlook_calendar'];
    const results: Record<string, unknown> = {
      userId: user.id,
      organizationId: user.organizationId,
    };

    for (const provider of providers) {
      try {
        // Try with org
        const resultWithOrg = await this.workos.pipes.getAccessToken({
          userId: user.id,
          organizationId: user.organizationId ?? undefined,
          provider,
        });

        results[`${provider}_with_org`] = {
          active: resultWithOrg.active,
          error: !resultWithOrg.active ? resultWithOrg.error : null,
        };

        // Try without org
        const resultNoOrg = await this.workos.pipes.getAccessToken({
          userId: user.id,
          provider,
        });

        results[`${provider}_no_org`] = {
          active: resultNoOrg.active,
          error: !resultNoOrg.active ? resultNoOrg.error : null,
        };
      } catch (error) {
        results[provider] = {
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }

    return results;
  }

  /**
   * Validates an access token with WorkOS and returns user info including organization
   * WorkOS access tokens are JWTs - we decode them to get the user ID
   * and then fetch user details and organization memberships using the WorkOS SDK
   */
  private async validateAccessToken(token: string): Promise<{
    id: string;
    email: string;
    organizationId: string | null;
  } | null> {
    try {
      this.logger.debug(`Validating token (first 30 chars): ${token.substring(0, 30)}...`);

      // Decode the JWT to extract user ID and organization ID
      const parts = token.split('.');
      if (parts.length !== 3) {
        this.logger.warn('Token is not a valid JWT format');
        return null;
      }

      // Decode payload (base64url)
      const payloadBase64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const payload = JSON.parse(Buffer.from(payloadBase64, 'base64').toString('utf-8')) as {
        sub: string; // user ID
        exp?: number;
        org_id?: string; // organization ID from token
      };

      this.logger.debug(
        `JWT payload: sub=${payload.sub}, exp=${payload.exp}, org_id=${payload.org_id}`,
      );

      // Check if token is expired
      if (payload.exp && payload.exp * 1000 < Date.now()) {
        this.logger.warn('Token has expired');
        return null;
      }

      // Get user details from WorkOS
      const user = await this.workos.userManagement.getUser(payload.sub);

      // Try to get organization ID from token first, then from memberships
      let organizationId: string | null = payload.org_id ?? null;

      if (!organizationId) {
        // Check if user has any organization memberships
        try {
          const memberships = await this.workos.userManagement.listOrganizationMemberships({
            userId: user.id,
            statuses: ['active'],
          });

          // Use autoPagination to get all memberships
          const allMemberships = await memberships.autoPagination();

          if (allMemberships.length > 0) {
            // Use the first active organization
            organizationId = allMemberships[0].organizationId;
            this.logger.debug(`Found organization membership: ${organizationId}`);
          }
        } catch (membershipError) {
          this.logger.warn('Failed to fetch organization memberships:', membershipError);
        }
      }

      this.logger.debug(`Token validated for user: ${user.email}, org: ${organizationId}`);
      return { id: user.id, email: user.email, organizationId };
    } catch (error) {
      this.logger.error('Token validation error:', error);
      return null;
    }
  }
}
