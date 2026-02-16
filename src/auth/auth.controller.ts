import { Controller, Get, Post, Body, Req, Res, Logger, HttpStatus } from '@nestjs/common';
import type { Request, Response } from 'express';
import { WorkOS } from '@workos-inc/node';
import { ConfigService } from '@/config/config.service';
import { Public } from '@/common/decorators/public.decorator';
import { DrizzleService } from '@/database/drizzle.service';
import { organization, member, user as userTable } from '@/database/schema';
import { eq, count, and } from 'drizzle-orm';
import { JITProvisioningService } from '@/session/services/jit-provisioning.service';
import { OnboardingService } from '@/onboarding/onboarding.service';

@Controller('api/auth')
export class AuthController {
  private readonly logger = new Logger(AuthController.name);
  private readonly workos: WorkOS;

  constructor(
    private readonly configService: ConfigService,
    private readonly drizzle: DrizzleService,
    private readonly jitProvisioning: JITProvisioningService,
    private readonly onboardingService: OnboardingService,
  ) {
    this.workos = new WorkOS(this.configService.get('WORKOS_API_KEY'));
  }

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
      const parts = token.split('.');
      if (parts.length !== 3) {
        return response.status(HttpStatus.UNAUTHORIZED).json({
          error: 'Unauthorized',
          message: 'Invalid token format',
        });
      }

      const payloadBase64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const payload = JSON.parse(Buffer.from(payloadBase64, 'base64').toString('utf-8')) as {
        sub: string;
        exp?: number;
        sid?: string;
      };

      if (payload.exp && payload.exp * 1000 < Date.now()) {
        return response.status(HttpStatus.UNAUTHORIZED).json({
          error: 'Unauthorized',
          message: 'Token has expired',
        });
      }

      const user = await this.workos.userManagement.getUser(payload.sub);
      const userName = [user.firstName, user.lastName].filter(Boolean).join(' ') || null;
      const userInfo = {
        email: user.email,
        name: userName,
        image: (user as { profilePictureUrl?: string | null }).profilePictureUrl ?? null,
      };

      // Get organization info
      let organizationId: string | null = null;
      let organizationName: string | null = null;

      try {
        const memberships = await this.workos.userManagement.listOrganizationMemberships({
          userId: user.id,
          statuses: ['active'],
        });
        const allMemberships = await memberships.autoPagination();
        if (allMemberships.length >= 1) {
          organizationId = allMemberships[0].organizationId;
          organizationName = allMemberships[0].organizationName;
        } else {
          // No memberships: try to auto-add user to org matching their email domain
          const domainMatch = await this.onboardingService.tryAddUserToOrgByDomain(
            user.id,
            userInfo,
          );
          if (domainMatch) {
            organizationId = domainMatch.organizationId;
            organizationName = domainMatch.organizationName;
            this.logger.log(`Auto-added user ${user.id} to org ${organizationId} (domain match)`);
          }
        }
      } catch (membershipError) {
        this.logger.warn('Could not fetch organization memberships:', membershipError);
      }

      if (organizationId) {
        try {
          await this.jitProvisioning.provisionUser(
            user.id,
            userInfo.email,
            userInfo.name,
            userInfo.image,
            organizationId,
          );
        } catch (jitError) {
          this.logger.warn('JIT provisioning failed in session check:', jitError);
        }
      }

      const { needsOnboarding, needsPersonalOnboarding } = await this.checkOnboardingStatus(
        payload.sub,
        organizationId,
        userInfo,
      );

      return response.json({
        user: {
          id: user.id,
          email: user.email,
          name: userName,
          organizationId,
          organizationName,
          needsOnboarding,
          needsPersonalOnboarding,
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

  @Get('session/refresh')
  @Public()
  async refreshSession(@Req() request: Request, @Res() response: Response) {
    return this.getSession(request, response);
  }

  @Get('desktop/login')
  @Public()
  async desktopLogin(@Req() request: Request, @Res() response: Response) {
    const workosClientId = this.configService.get('WORKOS_CLIENT_ID');
    const appUrl = this.configService.get('APP_URL') ?? 'http://localhost:8080';
    const redirectUri = `${appUrl}/api/auth/desktop/callback`;
    const organizationId = request.query.organization_id as string | undefined;

    if (!workosClientId) {
      this.logger.error('WORKOS_CLIENT_ID not configured');
      return response.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
        error: 'Configuration error',
        message: 'Authentication not configured',
      });
    }

    const authUrl = new URL('https://api.workos.com/user_management/authorize');
    authUrl.searchParams.set('client_id', workosClientId);
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('provider', 'authkit');

    if (organizationId) {
      authUrl.searchParams.set('organization_id', organizationId);
    }

    return response.redirect(authUrl.toString());
  }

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

      // Check if the token already has org_id
      const tokenParts = tokenData.access_token.split('.');
      let tokenHasOrgId = false;
      if (tokenParts.length === 3) {
        const payloadBase64 = tokenParts[1].replace(/-/g, '+').replace(/_/g, '/');
        const tokenPayload = JSON.parse(Buffer.from(payloadBase64, 'base64').toString('utf-8')) as {
          org_id?: string;
        };
        tokenHasOrgId = !!tokenPayload.org_id;
      }

      // Check if user has organization memberships
      let organizationId: string | null = null;
      let organizationName: string | null = null;

      try {
        const memberships = await this.workos.userManagement.listOrganizationMemberships({
          userId: tokenData.user.id,
          statuses: ['active'],
        });

        const allMemberships = await memberships.autoPagination();

        if (allMemberships.length >= 1) {
          organizationId = allMemberships[0].organizationId;
          organizationName = allMemberships[0].organizationName;

          // If user has an org but token doesn't have org_id, redirect to re-auth
          if (!tokenHasOrgId) {
            const reAuthUrl = `${appUrl}/api/auth/desktop/login?organization_id=${organizationId}`;
            return response.redirect(reAuthUrl);
          }
        } else {
          // No memberships: try to auto-add user to org matching their email domain.
          // This mirrors web session behavior so desktop users follow the same org assignment policy.
          const domainMatch = await this.onboardingService.tryAddUserToOrgByDomain(
            tokenData.user.id,
            {
              email: tokenData.user.email,
              name:
                [tokenData.user.first_name, tokenData.user.last_name].filter(Boolean).join(' ') ||
                null,
              image: null,
            },
          );

          if (domainMatch) {
            organizationId = domainMatch.organizationId;
            organizationName = domainMatch.organizationName;
            this.logger.log(
              `Auto-added user ${tokenData.user.id} to org ${organizationId} (domain match)`,
            );

            // Membership was created after token issuance, so request an org-scoped token.
            if (!tokenHasOrgId) {
              const reAuthUrl = `${appUrl}/api/auth/desktop/login?organization_id=${organizationId}`;
              return response.redirect(reAuthUrl);
            }
          }
        }
      } catch (membershipError) {
        this.logger.warn('Could not fetch organization memberships:', membershipError);
      }

      const userName =
        [tokenData.user.first_name, tokenData.user.last_name].filter(Boolean).join(' ') || null;
      const userProfile = {
        email: tokenData.user.email,
        name: userName,
        image: null,
      };

      if (organizationId) {
        try {
          await this.jitProvisioning.provisionUser(
            tokenData.user.id,
            userProfile.email,
            userProfile.name,
            userProfile.image,
            organizationId,
          );
        } catch (jitError) {
          this.logger.warn('JIT provisioning failed in desktop callback:', jitError);
        }
      }

      const { needsOnboarding, needsPersonalOnboarding } = await this.checkOnboardingStatus(
        tokenData.user.id,
        organizationId,
        userProfile,
      );

      const sessionUserInfo = {
        id: tokenData.user.id,
        email: tokenData.user.email,
        name: userName,
        organizationId,
        organizationName,
        needsOnboarding,
        needsPersonalOnboarding,
      };

      const encodedUser = Buffer.from(JSON.stringify(sessionUserInfo)).toString('base64url');

      // URL-encode tokens to prevent deep link parsing issues
      let successUrl = `collabute://auth/callback?token=${encodeURIComponent(tokenData.access_token)}&user=${encodedUser}`;

      if (tokenData.refresh_token) {
        successUrl += `&refresh_token=${encodeURIComponent(tokenData.refresh_token)}`;
      }

      this.logger.log(
        `Auth success: ${sessionUserInfo.email}, hasRefreshToken: ${!!tokenData.refresh_token}, needsOnboarding: ${needsOnboarding}`,
      );
      return response.redirect(successUrl);
    } catch (err) {
      this.logger.error('Desktop callback error:', err);
      const errorUrl =
        'collabute://auth/callback?error=callback_failed&message=Authentication callback failed';
      return response.redirect(errorUrl);
    }
  }

  @Get('logout')
  @Public()
  async logout(@Res() response: Response) {
    return response.json({ success: true });
  }

  private async checkOnboardingStatus(
    userId: string,
    organizationId: string | null,
    userInfo?: { email: string; name: string | null; image: string | null },
  ): Promise<{ needsOnboarding: boolean; needsPersonalOnboarding: boolean }> {
    let needsOnboarding = false;
    let needsPersonalOnboarding = false;

    let resolvedUserId = userId;
    try {
      const resolved = await this.jitProvisioning.resolveUserId(userId);
      if (resolved) resolvedUserId = resolved;
    } catch {
      // Continue with original userId
    }

    // First, check if user has completed their personal profile (name/jobTitle)
    let userHasProfile = false;
    try {
      const [localUser] = await this.drizzle.db
        .select({ name: userTable.name, jobTitle: userTable.jobTitle })
        .from(userTable)
        .where(eq(userTable.id, resolvedUserId))
        .limit(1);

      userHasProfile = !!(localUser && localUser.name && localUser.jobTitle);
    } catch {
      // Default to no profile on error
    }

    // If user doesn't have profile, they need personal onboarding
    if (!userHasProfile) {
      needsPersonalOnboarding = true;
    }

    if (!organizationId) {
      // No org means they need full onboarding (profile + org setup)
      return { needsOnboarding: true, needsPersonalOnboarding };
    }

    // Check if user is a member of the organization
    let isMember = false;
    try {
      const [memberRecord] = await this.drizzle.db
        .select()
        .from(member)
        .where(and(eq(member.organizationId, organizationId), eq(member.userId, resolvedUserId)))
        .limit(1);

      isMember = !!memberRecord;
    } catch {
      // Default to not a member on error
    }

    // If user is not a member, try JIT provisioning then re-check
    if (!isMember && organizationId && userInfo) {
      try {
        const provisioned = await this.jitProvisioning.provisionUser(
          userId,
          userInfo.email,
          userInfo.name,
          userInfo.image,
          organizationId,
        );

        const [memberRecord] = await this.drizzle.db
          .select()
          .from(member)
          .where(and(eq(member.organizationId, organizationId), eq(member.userId, provisioned.id)))
          .limit(1);

        isMember = !!memberRecord;
      } catch (jitError) {
        this.logger.warn('JIT provisioning failed during onboarding check:', jitError);
      }
    }

    // If user is not a member, they need onboarding to set up the org
    if (!isMember) {
      needsOnboarding = true;
      return { needsOnboarding, needsPersonalOnboarding };
    }

    try {
      const [orgData] = await this.drizzle.db
        .select({
          onboardingCompleted: organization.onboardingCompleted,
          name: organization.name,
        })
        .from(organization)
        .where(eq(organization.id, organizationId))
        .limit(1);

      if (orgData) {
        const [memberCount] = await this.drizzle.db
          .select({ count: count() })
          .from(member)
          .where(eq(member.organizationId, organizationId));

        const isFirstMember = (memberCount?.count ?? 0) <= 1;

        // Require onboarding if:
        // 1. Org onboarding is incomplete AND user is first member AND has profile
        // 2. OR org was skipped (has default name "My Organization") AND user is first member AND has profile
        if (userHasProfile && isFirstMember) {
          const wasSkipped = orgData.name === 'My Organization';
          const isIncomplete = orgData.onboardingCompleted === false;

          if (isIncomplete || wasSkipped) {
            needsOnboarding = true;
          }
        }
      }
    } catch {
      // Default to no onboarding on error
    }

    return { needsOnboarding, needsPersonalOnboarding };
  }

  @Post('token/refresh')
  @Public()
  async refreshToken(@Body() body: { refreshToken: string }, @Res() response: Response) {
    const { refreshToken } = body;

    if (!refreshToken) {
      return response.status(HttpStatus.BAD_REQUEST).json({
        error: 'Bad Request',
        message: 'Refresh token is required',
      });
    }

    try {
      const workosClientId = this.configService.get('WORKOS_CLIENT_ID');
      const workosApiKey = this.configService.get('WORKOS_API_KEY');

      const tokenResponse = await fetch('https://api.workos.com/user_management/authenticate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          client_id: workosClientId,
          client_secret: workosApiKey,
          grant_type: 'refresh_token',
          refresh_token: refreshToken,
        }),
      });

      if (!tokenResponse.ok) {
        this.logger.warn(`Token refresh failed: ${tokenResponse.status}`);
        return response.status(HttpStatus.UNAUTHORIZED).json({
          error: 'Unauthorized',
          message: 'Refresh token is invalid or expired',
        });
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

      this.logger.log(`Token refreshed: ${tokenData.user.email}`);

      return response.json({
        token: tokenData.access_token,
        refreshToken: tokenData.refresh_token,
        user: {
          id: tokenData.user.id,
          email: tokenData.user.email,
          name:
            [tokenData.user.first_name, tokenData.user.last_name].filter(Boolean).join(' ') || null,
        },
      });
    } catch (error) {
      this.logger.error('Token refresh error:', error);
      return response.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
        error: 'Internal Server Error',
        message: 'Failed to refresh token',
      });
    }
  }
}
