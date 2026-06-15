import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpStatus,
  Inject,
  Logger,
  Patch,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { WorkOS } from '@workos-inc/node';
import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import { z } from 'zod';
import { ConfigService } from '@/core/config/config.service';
import { Public } from '@/core/common/decorators/public.decorator';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import { resolveBriefingProfile } from '@/core/common/briefing-profiles';
import { DrizzleService } from '@/database/drizzle.service';
import {
  organization,
  member,
  user as userTable,
  organizationBilling,
  mobileAuthExchangeCodes,
} from '@/database/schema';
import { eq, count, and, lt, asc } from 'drizzle-orm';
import { JITProvisioningService } from '@/identity/session/services/jit-provisioning.service';
import { OnboardingService } from '@/identity/onboarding/onboarding.service';
import {
  SESSION_VALIDATOR,
  type ISessionValidator,
} from '@/identity/session/interfaces/session-validator.interface';
import type { RequestUser } from '@/identity/session/types';

interface LoginStatePayload {
  return_to?: string;
  /** Which client kicked off the OAuth flow. Drives the final deep-link scheme. */
  client?: ClientKind;
  /** PKCE code challenge (base64url SHA-256 of verifier). Only set for mobile. */
  code_challenge?: string;
  /** Method used to derive the challenge. Only 'S256' is accepted. */
  code_challenge_method?: string;
  /** Client-generated nonce echoed back to the mobile app for CSRF protection. */
  mobile_state?: string;
  /** Client-generated nonce echoed back to the desktop app for CSRF protection. */
  desktop_state?: string;
}

/** Window during which the mobile app must redeem an exchange_code. */
const EXCHANGE_CODE_TTL_MS = 60_000;

/**
 * OAuth flow variants. Controls the WorkOS callback path and the final
 * deep-link scheme used to return tokens to the native app.
 *
 * - `desktop`     → `/api/auth/desktop/callback` → `collabute://auth/callback`
 * - `desktop-dev` → `/api/auth/desktop/callback` → `collabute-dev://auth/callback`
 * - `mobile`      → `/api/auth/mobile/callback`  → `collabute-mobile://auth/callback`
 * - `web`         → `/api/auth/web/callback`     → browser redirect + `wos-session` cookie
 */
type ClientKind = 'desktop' | 'desktop-dev' | 'mobile' | 'web';

interface ClientFlowConfig {
  /** WorkOS `redirect_uri` path; also the public callback route. */
  callbackPath: string;
  /** Public login route (used when we need to re-prompt auth mid-flow). */
  loginPath: string;
  /** Custom URL scheme used to return tokens to the native app. */
  scheme: string;
}

interface SessionUserInfoPayload {
  id: string;
  email: string;
  name: string | null;
  organizationId: string | null;
  organizationName: string | null;
  needsOnboarding: boolean;
  needsPersonalOnboarding: boolean;
  role: string | null;
  jobTitle: string | null;
  briefingProfile: ReturnType<typeof resolveBriefingProfile>;
  timezone: string | null;
  plan?: string | null;
}

const CLIENT_FLOWS: Record<ClientKind, ClientFlowConfig> = {
  desktop: {
    callbackPath: '/api/auth/desktop/callback',
    loginPath: '/api/auth/desktop/login',
    scheme: 'collabute',
  },
  'desktop-dev': {
    callbackPath: '/api/auth/desktop/callback',
    loginPath: '/api/auth/desktop-dev/login',
    scheme: 'collabute-dev',
  },
  mobile: {
    callbackPath: '/api/auth/mobile/callback',
    loginPath: '/api/auth/mobile/login',
    scheme: 'collabute-mobile',
  },
  web: {
    callbackPath: '/api/auth/web/callback',
    loginPath: '/api/auth/web/login',
    scheme: '',
  },
};

const updateTimezoneSchema = z.object({
  timezone: z.string().min(1).max(80),
});

@Controller('api/auth')
export class AuthController {
  private readonly logger = new Logger(AuthController.name);
  private readonly workos: WorkOS;

  constructor(
    private readonly configService: ConfigService,
    private readonly drizzle: DrizzleService,
    private readonly jitProvisioning: JITProvisioningService,
    private readonly onboardingService: OnboardingService,
    @Inject(SESSION_VALIDATOR)
    private readonly sessionValidator: ISessionValidator,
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

      const sessionUserInfo = await this.buildSessionUserInfo({
        workosUserId: user.id,
        email: user.email,
        name: userName,
        image: userInfo.image,
        organizationId,
        organizationName,
        includePlan: true,
        logContext: 'session check',
      });

      return response.json({
        user: sessionUserInfo,
      });
    } catch (error) {
      this.logger.error('Session validation error:', error);
      return response.status(HttpStatus.UNAUTHORIZED).json({
        error: 'Unauthorized',
        message: 'Token validation failed',
      });
    }
  }

  @Patch('timezone')
  async updateTimezone(@CurrentUser() user: RequestUser, @Body() body: { timezone?: string }) {
    const parsed = updateTimezoneSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.errors);
    }

    try {
      new Intl.DateTimeFormat('en-US', { timeZone: parsed.data.timezone }).format(new Date());
    } catch {
      throw new BadRequestException('Invalid timezone');
    }

    await this.drizzle.db
      .update(userTable)
      .set({ timezone: parsed.data.timezone })
      .where(eq(userTable.id, user.id));

    return { success: true, timezone: parsed.data.timezone };
  }

  @Get('session/refresh')
  @Public()
  async refreshSession(@Req() request: Request, @Res() response: Response) {
    return this.getSession(request, response);
  }

  @Get('login')
  @Public()
  async login(@Req() request: Request, @Res() response: Response) {
    const params = new URLSearchParams();
    const returnTo = this.coerceQueryString(
      request.query.redirect,
      this.coerceQueryString(request.query.return_to),
    );
    const organizationId = this.coerceQueryString(request.query.organization_id);

    if (returnTo) {
      params.set('return_to', returnTo);
    }
    if (organizationId) {
      params.set('organization_id', organizationId);
    }

    const loginPath = params.size
      ? `/api/auth/web/login?${params.toString()}`
      : '/api/auth/web/login';
    return response.redirect(loginPath);
  }

  @Get('callback')
  @Public()
  async callback(@Req() request: Request, @Res() response: Response) {
    return this.desktopCallback(request, response);
  }

  @Get('desktop/login')
  @Public()
  async desktopLogin(@Req() request: Request, @Res() response: Response) {
    return this.beginWorkOSLogin(request, response, 'desktop');
  }

  @Get('desktop-dev/login')
  @Public()
  async desktopDevLogin(@Req() request: Request, @Res() response: Response) {
    return this.beginWorkOSLogin(request, response, 'desktop-dev');
  }

  @Get('desktop/callback')
  @Public()
  async desktopCallback(@Req() request: Request, @Res() response: Response) {
    const state = this.coerceQueryString(request.query.state);
    const loginState = this.decodeLoginState(state);
    const client: ClientKind = loginState?.client === 'desktop-dev' ? 'desktop-dev' : 'desktop';
    return this.completeWorkOSLogin(request, response, client);
  }

  @Get('mobile/login')
  @Public()
  async mobileLogin(@Req() request: Request, @Res() response: Response) {
    return this.beginWorkOSLogin(request, response, 'mobile');
  }

  @Get('mobile/callback')
  @Public()
  async mobileCallback(@Req() request: Request, @Res() response: Response) {
    return this.completeWorkOSLogin(request, response, 'mobile');
  }

  @Get('web/login')
  @Public()
  async webLogin(@Req() request: Request, @Res() response: Response) {
    return this.beginWorkOSLogin(request, response, 'web');
  }

  @Get('web/callback')
  @Public()
  async webCallback(@Req() request: Request, @Res() response: Response) {
    return this.completeWorkOSLogin(request, response, 'web');
  }

  private async beginWorkOSLogin(request: Request, response: Response, client: ClientKind) {
    const flow = CLIENT_FLOWS[client];
    const workosClientId = this.configService.get('WORKOS_CLIENT_ID');
    const appUrl = this.configService.get('APP_URL') ?? 'http://localhost:8080';
    const redirectUri = `${appUrl}${flow.callbackPath}`;
    const organizationId = this.coerceQueryString(request.query.organization_id);
    const requestedReturnTo = this.coerceQueryString(
      request.query.return_to,
      this.coerceQueryString(request.query.redirect),
    );
    const sanitizedReturnTo =
      this.sanitizeReturnTo(requestedReturnTo, request) ??
      (client === 'web' ? this.defaultWebReturnTo(request) : undefined);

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

    const screenHint = this.coerceQueryString(request.query.screen_hint);
    if (screenHint === 'sign-up') {
      authUrl.searchParams.set('screen_hint', 'sign-up');
    }

    const mobilePkce = client === 'mobile' ? this.extractMobilePkce(request) : undefined;
    const desktopPkce =
      client === 'desktop' || client === 'desktop-dev'
        ? this.extractDesktopPkce(request)
        : undefined;
    if (client === 'mobile' && !mobilePkce) {
      this.logger.warn('Mobile login rejected: missing or invalid PKCE challenge');
      return response.status(HttpStatus.BAD_REQUEST).json({
        error: 'Bad Request',
        message: 'code_challenge (S256) and state are required for mobile login',
      });
    }
    if ((client === 'desktop' || client === 'desktop-dev') && !desktopPkce) {
      this.logger.warn('Desktop login rejected: missing or invalid PKCE challenge');
      return response.status(HttpStatus.BAD_REQUEST).json({
        error: 'Bad Request',
        message: 'code_challenge (S256) and state are required for desktop login',
      });
    }

    if (client === 'web' && !sanitizedReturnTo) {
      this.logger.warn('Web login rejected: missing return_to');
      return response.status(HttpStatus.BAD_REQUEST).json({
        error: 'Bad Request',
        message: 'return_to is required for web login',
      });
    }

    if (sanitizedReturnTo || client !== 'desktop' || mobilePkce || desktopPkce) {
      authUrl.searchParams.set(
        'state',
        this.encodeLoginState({
          ...(sanitizedReturnTo ? { return_to: sanitizedReturnTo } : {}),
          ...(desktopPkce ?? {}),
          ...(client !== 'desktop' ? { client } : {}),
          ...(mobilePkce ?? {}),
        }),
      );
    }

    return response.redirect(authUrl.toString());
  }

  private async completeWorkOSLogin(request: Request, response: Response, client: ClientKind) {
    const flow = CLIENT_FLOWS[client];
    const { code, error, error_description } = request.query;
    const state = this.coerceQueryString(request.query.state);
    const loginState = this.decodeLoginState(state);
    const returnTo = this.resolveClientReturnTo(client, loginState?.return_to, request);

    if (error) {
      this.logger.error(`${client} auth error: ${error} - ${error_description}`);
      if (returnTo) {
        const redirectUrl = this.withQuery(returnTo, {
          auth_error: String(error),
          auth_error_description: String(error_description || 'Authentication failed'),
        });
        return response.redirect(redirectUrl);
      }
      const errorUrl = `${flow.scheme}://auth/callback?error=${error}&message=${encodeURIComponent(String(error_description || 'Authentication failed'))}`;
      return response.redirect(errorUrl);
    }

    if (!code) {
      if (returnTo) {
        const redirectUrl = this.withQuery(returnTo, {
          auth_error: 'no_code',
          auth_error_description: 'No authorization code received',
        });
        return response.redirect(redirectUrl);
      }
      const errorUrl = `${flow.scheme}://auth/callback?error=no_code&message=No authorization code received`;
      return response.redirect(errorUrl);
    }

    try {
      const workosClientId = this.configService.get('WORKOS_CLIENT_ID');
      const workosApiKey = this.configService.get('WORKOS_API_KEY');
      const appUrl = this.configService.get('APP_URL') ?? 'http://localhost:8080';
      const redirectUri = `${appUrl}${flow.callbackPath}`;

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
        if (returnTo) {
          const redirectUrl = this.withQuery(returnTo, {
            auth_error: 'token_exchange_failed',
            auth_error_description: 'Failed to authenticate',
          });
          return response.redirect(redirectUrl);
        }
        const errorUrl = `${flow.scheme}://auth/callback?error=token_exchange_failed&message=Failed to authenticate`;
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
            const reAuthUrl = this.buildReAuthUrl(
              appUrl,
              organizationId,
              returnTo,
              client,
              loginState,
            );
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
              const reAuthUrl = this.buildReAuthUrl(
                appUrl,
                organizationId,
                returnTo,
                client,
                loginState,
              );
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

      const sessionUserInfo = await this.buildSessionUserInfo({
        workosUserId: tokenData.user.id,
        email: tokenData.user.email,
        name: userName,
        image: userProfile.image,
        organizationId,
        organizationName,
        logContext: `${client} callback`,
      });

      const encodedUser = Buffer.from(JSON.stringify(sessionUserInfo)).toString('base64url');

      if (returnTo || client === 'web') {
        this.setSessionCookie(response, tokenData.access_token);
        return response.redirect(returnTo ?? this.defaultWebReturnTo(request));
      }

      if (client === 'mobile' || client === 'desktop' || client === 'desktop-dev') {
        if (!loginState?.code_challenge || loginState.code_challenge_method !== 'S256') {
          this.logger.error(`${client} callback is missing PKCE state - refusing to ship tokens`);
          const errorUrl = `${flow.scheme}://auth/callback?error=pkce_missing&message=Authentication state was invalid`;
          return response.redirect(errorUrl);
        }
        const exchangeCode = this.generateExchangeCode();
        // Don't set userId — the WorkOS id may not yet exist in the local user
        // table if JIT provisioning is lagging; the FK isn't needed for the
        // one-shot exchange.
        await this.drizzle.db.insert(mobileAuthExchangeCodes).values({
          codeHash: this.hashExchangeCode(exchangeCode),
          codeChallenge: loginState.code_challenge,
          codeChallengeMethod: 'S256',
          accessToken: tokenData.access_token,
          refreshToken: tokenData.refresh_token ?? null,
          userPayload: JSON.stringify(sessionUserInfo),
          expiresAt: new Date(Date.now() + EXCHANGE_CODE_TTL_MS),
        });

        const clientState =
          client === 'mobile' ? (loginState.mobile_state ?? '') : (loginState.desktop_state ?? '');
        const successUrl =
          `${flow.scheme}://auth/callback?exchange_code=${encodeURIComponent(exchangeCode)}` +
          (clientState ? `&state=${encodeURIComponent(clientState)}` : '');

        this.logger.log(
          `${client} auth staged for ${sessionUserInfo.email} (hasRefreshToken: ${!!tokenData.refresh_token})`,
        );
        return response.redirect(successUrl);
      }

      // URL-encode tokens to prevent deep link parsing issues
      let successUrl = `${flow.scheme}://auth/callback?token=${encodeURIComponent(tokenData.access_token)}&user=${encodedUser}`;

      if (tokenData.refresh_token) {
        successUrl += `&refresh_token=${encodeURIComponent(tokenData.refresh_token)}`;
      }
      if (loginState?.desktop_state) {
        successUrl += `&state=${encodeURIComponent(loginState.desktop_state)}`;
      }

      this.logger.log(
        `Auth success (${client}): ${sessionUserInfo.email}, hasRefreshToken: ${!!tokenData.refresh_token}, needsOnboarding: ${sessionUserInfo.needsOnboarding}`,
      );
      return response.redirect(successUrl);
    } catch (err) {
      this.logger.error(`${client} callback error:`, err);
      if (returnTo) {
        const redirectUrl = this.withQuery(returnTo, {
          auth_error: 'callback_failed',
          auth_error_description: 'Authentication callback failed',
        });
        return response.redirect(redirectUrl);
      }
      const errorUrl = `${flow.scheme}://auth/callback?error=callback_failed&message=Authentication callback failed`;
      return response.redirect(errorUrl);
    }
  }

  @Get('logout')
  @Public()
  async logout(@Req() request: Request, @Res() response: Response) {
    response.clearCookie('wos-session', {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: this.configService.isProduction,
    });

    const sessionId = await this.extractWorkOSSessionId(request);
    if (sessionId) {
      try {
        await this.workos.userManagement.revokeSession({ sessionId });
      } catch (error) {
        this.logger.warn(`Failed to revoke WorkOS session: ${String(error)}`);
      }
    }

    return response.json({ success: true });
  }

  private async extractWorkOSSessionId(request: Request): Promise<string | null> {
    const authHeader = request.headers.authorization;
    const token = authHeader?.startsWith('Bearer ')
      ? authHeader.slice(7)
      : typeof request.cookies?.['wos-session'] === 'string'
        ? request.cookies['wos-session']
        : null;

    if (!token) {
      return null;
    }

    return await this.sessionValidator.getVerifiedSessionId(token);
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

    // If the user already belongs to ANY fully-onboarded organization, they are
    // an established user and must not be sent through org onboarding — even if
    // the session resolved a different, incomplete org. WorkOS
    // listOrganizationMemberships returns memberships in an unstable order, so a
    // multi-org user (or one with a stray empty "My Organization" created by an
    // earlier loop) could otherwise be handed an incomplete org where they are
    // the sole member and get bounced into setup on every refresh. Personal
    // onboarding is independent and still applies if their profile is missing.
    try {
      const [completedMembership] = await this.drizzle.db
        .select({ organizationId: member.organizationId })
        .from(member)
        .innerJoin(organization, eq(organization.id, member.organizationId))
        .where(
          and(eq(member.userId, resolvedUserId), eq(organization.onboardingCompleted, true)),
        )
        .limit(1);
      if (completedMembership) {
        return { needsOnboarding: false, needsPersonalOnboarding };
      }
    } catch {
      // Fall through to the per-org checks below.
    }

    // The caller may hand us a null org even for a fully-onboarded user: the
    // session/refresh paths resolve the active org from WorkOS
    // (listOrganizationMemberships), which can come back empty, throw on a
    // transient error, or return an unordered first row. Treating "org
    // unresolved right now" as "needs onboarding" bounced established users
    // back into the setup flow on a random token refresh. Fall back to the
    // user's persisted memberships (DB is the source of truth) before
    // concluding they need onboarding.
    if (!organizationId) {
      try {
        const fallbackMemberships = await this.drizzle.db
          .select({ organizationId: member.organizationId })
          .from(member)
          .where(eq(member.userId, resolvedUserId))
          .orderBy(asc(member.createdAt));
        if (fallbackMemberships.length > 0) {
          organizationId = fallbackMemberships[0].organizationId;
        }
      } catch {
        // Fall through to the genuine no-org case below.
      }
    }

    if (!organizationId) {
      // Genuinely no membership anywhere — needs full onboarding (profile + org).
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

  private async buildSessionUserInfo(input: {
    workosUserId: string;
    email: string;
    name: string | null;
    image: string | null;
    organizationId: string | null;
    organizationName: string | null;
    includePlan?: boolean;
    logContext: string;
  }): Promise<SessionUserInfoPayload> {
    let resolvedUserId = input.workosUserId;
    const userInfo = {
      email: input.email,
      name: input.name,
      image: input.image,
    };

    if (input.organizationId) {
      try {
        const provisioned = await this.jitProvisioning.provisionUser(
          input.workosUserId,
          input.email,
          input.name,
          input.image,
          input.organizationId,
        );
        resolvedUserId = provisioned.id;
      } catch (jitError) {
        this.logger.warn(`JIT provisioning failed in ${input.logContext}:`, jitError);
        try {
          const resolved = await this.jitProvisioning.resolveUserId(input.workosUserId);
          if (resolved) resolvedUserId = resolved;
        } catch {
          // Keep the WorkOS id fallback.
        }
      }
    } else {
      try {
        const resolved = await this.jitProvisioning.resolveUserId(input.workosUserId);
        if (resolved) resolvedUserId = resolved;
      } catch {
        // Keep the WorkOS id fallback.
      }
    }

    const { needsOnboarding, needsPersonalOnboarding } = await this.checkOnboardingStatus(
      resolvedUserId,
      input.organizationId,
      userInfo,
    );

    let userRole: string | null = null;
    let userTimezone: string | null = null;
    let userJobTitle: string | null = null;
    if (input.organizationId) {
      try {
        const [memberRecord] = await this.drizzle.db
          .select({ role: member.role, timezone: userTable.timezone, jobTitle: userTable.jobTitle })
          .from(member)
          .innerJoin(userTable, eq(userTable.id, member.userId))
          .where(
            and(eq(member.organizationId, input.organizationId), eq(member.userId, resolvedUserId)),
          )
          .limit(1);
        userRole = memberRecord?.role ?? null;
        userTimezone = memberRecord?.timezone ?? null;
        userJobTitle = memberRecord?.jobTitle ?? null;
      } catch {
        // Ignore role/profile fetch errors.
      }
    }

    let planTier: string | null | undefined;
    if (input.includePlan && input.organizationId) {
      try {
        const [billingRecord] = await this.drizzle.db
          .select({ currentTier: organizationBilling.currentTier })
          .from(organizationBilling)
          .where(eq(organizationBilling.organizationId, input.organizationId))
          .limit(1);
        planTier = billingRecord?.currentTier ?? null;
      } catch {
        planTier = null;
      }
    }

    return {
      id: resolvedUserId,
      email: input.email,
      name: input.name,
      organizationId: input.organizationId,
      organizationName: input.organizationName,
      needsOnboarding,
      needsPersonalOnboarding,
      role: userRole,
      jobTitle: userJobTitle,
      briefingProfile: resolveBriefingProfile({
        jobTitle: userJobTitle,
        membershipRole: userRole,
      }),
      timezone: userTimezone,
      ...(input.includePlan ? { plan: planTier ?? null } : {}),
    };
  }

  @Post('mobile/exchange')
  @Public()
  async exchangeMobileCode(
    @Body() body: { exchange_code?: string; code_verifier?: string },
    @Res() response: Response,
  ) {
    return this.exchangePkceCode(body, response);
  }

  @Post('desktop/exchange')
  @Public()
  async exchangeDesktopCode(
    @Body() body: { exchange_code?: string; code_verifier?: string },
    @Res() response: Response,
  ) {
    return this.exchangePkceCode(body, response);
  }

  private async exchangePkceCode(
    body: { exchange_code?: string; code_verifier?: string },
    response: Response,
  ) {
    const exchangeCode = typeof body?.exchange_code === 'string' ? body.exchange_code : '';
    const codeVerifier = typeof body?.code_verifier === 'string' ? body.code_verifier : '';

    if (!exchangeCode || !codeVerifier) {
      return response.status(HttpStatus.BAD_REQUEST).json({
        error: 'Bad Request',
        message: 'exchange_code and code_verifier are required',
      });
    }

    // Spec: verifier must be 43-128 URL-safe chars.
    if (
      codeVerifier.length < 43 ||
      codeVerifier.length > 128 ||
      !/^[A-Za-z0-9_\-.~]+$/.test(codeVerifier)
    ) {
      return response.status(HttpStatus.BAD_REQUEST).json({
        error: 'Bad Request',
        message: 'code_verifier is malformed',
      });
    }

    const codeHash = this.hashExchangeCode(exchangeCode);
    const [record] = await this.drizzle.db
      .select()
      .from(mobileAuthExchangeCodes)
      .where(eq(mobileAuthExchangeCodes.codeHash, codeHash))
      .limit(1);

    if (!record || record.consumedAt || record.expiresAt.getTime() < Date.now()) {
      if (record) {
        // Consume even on failure so brute-forcing verifiers is bounded to one
        // attempt per exchange_code.
        await this.drizzle.db
          .delete(mobileAuthExchangeCodes)
          .where(eq(mobileAuthExchangeCodes.id, record.id));
      }
      return response.status(HttpStatus.UNAUTHORIZED).json({
        error: 'Unauthorized',
        message: 'exchange_code is invalid or expired',
      });
    }

    const computedChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
    const expected = Buffer.from(record.codeChallenge, 'utf8');
    const actual = Buffer.from(computedChallenge, 'utf8');
    const challengeMatches = expected.length === actual.length && timingSafeEqual(expected, actual);

    // One-shot: delete before returning tokens so a replay cannot reuse the code.
    await this.drizzle.db
      .delete(mobileAuthExchangeCodes)
      .where(eq(mobileAuthExchangeCodes.id, record.id));

    if (!challengeMatches) {
      this.logger.warn('PKCE verifier mismatch on mobile exchange');
      return response.status(HttpStatus.UNAUTHORIZED).json({
        error: 'Unauthorized',
        message: 'code_verifier did not match code_challenge',
      });
    }

    let user: unknown = {};
    try {
      user = JSON.parse(record.userPayload);
    } catch {
      this.logger.warn('Stored user_payload was not JSON — returning empty user');
    }

    return response.json({
      token: record.accessToken,
      refreshToken: record.refreshToken,
      user,
    });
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
        const errorBody = await tokenResponse.text().catch(() => '');
        const invalidRefreshToken = this.isInvalidRefreshTokenResponse(
          tokenResponse.status,
          errorBody,
        );
        this.logger.warn(
          `Token refresh failed: ${tokenResponse.status}${errorBody ? ` - ${errorBody}` : ''}`,
        );

        if (invalidRefreshToken) {
          return response.status(HttpStatus.UNAUTHORIZED).json({
            error: 'Unauthorized',
            message: 'Refresh token is invalid or expired',
          });
        }

        const retryableStatus =
          tokenResponse.status === HttpStatus.TOO_MANY_REQUESTS
            ? HttpStatus.TOO_MANY_REQUESTS
            : HttpStatus.BAD_GATEWAY;

        return response.status(retryableStatus).json({
          error: 'Refresh temporarily unavailable',
          message: 'Failed to refresh token; please retry',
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

      const userName =
        [tokenData.user.first_name, tokenData.user.last_name].filter(Boolean).join(' ') || null;
      const userProfile = {
        email: tokenData.user.email,
        name: userName,
        image: null,
      };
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
        }
      } catch (membershipError) {
        this.logger.warn('Could not fetch organization memberships during token refresh:', membershipError);
      }

      const sessionUserInfo = await this.buildSessionUserInfo({
        workosUserId: tokenData.user.id,
        email: tokenData.user.email,
        name: userName,
        image: userProfile.image,
        organizationId,
        organizationName,
        logContext: 'token refresh',
      });

      return response.json({
        token: tokenData.access_token,
        refreshToken: tokenData.refresh_token,
        user: sessionUserInfo,
      });
    } catch (error) {
      this.logger.error('Token refresh error:', error);
      return response.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
        error: 'Internal Server Error',
        message: 'Failed to refresh token',
      });
    }
  }

  private isInvalidRefreshTokenResponse(status: number, errorBody: string): boolean {
    if (status === HttpStatus.UNAUTHORIZED) return true;
    if (status !== HttpStatus.BAD_REQUEST) return false;

    const normalizedBody = errorBody.toLowerCase();
    return (
      normalizedBody.includes('invalid_grant') ||
      normalizedBody.includes('refresh token') ||
      normalizedBody.includes('expired')
    );
  }

  private buildReAuthUrl(
    appUrl: string,
    organizationId: string,
    returnTo?: string,
    client: ClientKind = 'desktop',
    loginState?: LoginStatePayload | null,
  ): string {
    const query = new URLSearchParams({ organization_id: organizationId });
    if (returnTo) {
      query.set('return_to', returnTo);
    }

    const clientState = client === 'mobile' ? loginState?.mobile_state : loginState?.desktop_state;
    if (loginState?.code_challenge && loginState.code_challenge_method === 'S256' && clientState) {
      query.set('code_challenge', loginState.code_challenge);
      query.set('code_challenge_method', 'S256');
      query.set('state', clientState);
    }

    return `${appUrl}${CLIENT_FLOWS[client].loginPath}?${query.toString()}`;
  }

  private setSessionCookie(response: Response, accessToken: string): void {
    const ttlMs = this.extractTokenTtlMs(accessToken);

    response.cookie('wos-session', accessToken, {
      httpOnly: true,
      secure: this.configService.isProduction,
      sameSite: 'lax',
      path: '/',
      ...(ttlMs ? { maxAge: ttlMs } : {}),
    });
  }

  private extractTokenTtlMs(token: string): number | undefined {
    try {
      const parts = token.split('.');
      if (parts.length !== 3) return undefined;

      const payloadBase64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const payload = JSON.parse(Buffer.from(payloadBase64, 'base64').toString('utf-8')) as {
        exp?: number;
      };

      if (!payload.exp) return undefined;
      const ttlMs = payload.exp * 1000 - Date.now();
      if (ttlMs <= 0) return undefined;
      return ttlMs;
    } catch {
      return undefined;
    }
  }

  /**
   * Pulls PKCE fields from the mobile login request. Requires both a challenge
   * and a state nonce; rejects any method other than S256. Returns undefined if
   * anything is missing or malformed so the caller can short-circuit.
   */
  private extractMobilePkce(request: Request):
    | {
        code_challenge: string;
        code_challenge_method: 'S256';
        mobile_state: string;
      }
    | undefined {
    const challenge = this.coerceQueryString(request.query.code_challenge);
    const method = this.coerceQueryString(request.query.code_challenge_method) ?? 'S256';
    const mobileState = this.coerceQueryString(request.query.state);

    if (!challenge || !mobileState || method !== 'S256') return undefined;

    // base64url alphabet, 43 chars = 256 bits (SHA-256 output) — the only length
    // we accept under S256.
    if (!/^[A-Za-z0-9_-]{43}$/.test(challenge)) return undefined;
    // Keep state compact but unguessable. 22-128 chars is plenty.
    if (mobileState.length < 22 || mobileState.length > 128) return undefined;

    return {
      code_challenge: challenge,
      code_challenge_method: 'S256',
      mobile_state: mobileState,
    };
  }

  private extractDesktopPkce(request: Request):
    | {
        code_challenge: string;
        code_challenge_method: 'S256';
        desktop_state: string;
      }
    | undefined {
    const challenge = this.coerceQueryString(request.query.code_challenge);
    const method = this.coerceQueryString(request.query.code_challenge_method) ?? 'S256';
    const desktopState = this.coerceQueryString(request.query.state);

    if (!challenge || !desktopState || method !== 'S256') return undefined;
    if (!/^[A-Za-z0-9_-]{43}$/.test(challenge)) return undefined;
    if (desktopState.length < 22 || desktopState.length > 128) return undefined;

    return {
      code_challenge: challenge,
      code_challenge_method: 'S256',
      desktop_state: desktopState,
    };
  }

  /** Fresh opaque code handed to the mobile app; never stored in plaintext. */
  private generateExchangeCode(): string {
    return randomBytes(32).toString('base64url');
  }

  private hashExchangeCode(code: string): string {
    return createHash('sha256').update(code).digest('base64url');
  }

  private encodeLoginState(payload: LoginStatePayload): string {
    return Buffer.from(JSON.stringify(payload)).toString('base64url');
  }

  private decodeLoginState(state: string | undefined): LoginStatePayload | null {
    if (!state) return null;

    try {
      const parsed = JSON.parse(
        Buffer.from(state, 'base64url').toString('utf-8'),
      ) as LoginStatePayload;
      if (!parsed || typeof parsed !== 'object') return null;
      return parsed;
    } catch {
      return null;
    }
  }

  private defaultWebReturnTo(request: Request): string {
    const landingUrl = this.configService.get('LANDING_URL') ?? 'https://collabute.ai';
    try {
      return new URL('/app', landingUrl).toString();
    } catch {
      return 'https://collabute.ai/app';
    }
  }

  private resolveClientReturnTo(
    client: ClientKind,
    candidate: string | undefined,
    request: Request,
  ): string | undefined {
    const sanitized = this.sanitizeReturnTo(candidate, request);
    if (client === 'web') {
      return sanitized ?? this.defaultWebReturnTo(request);
    }

    return sanitized;
  }

  private sanitizeReturnTo(candidate: string | undefined, request: Request): string | undefined {
    if (!candidate) return undefined;
    const trimmed = candidate.trim();
    if (!trimmed) return undefined;

    if (trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.startsWith('/\\')) {
      return trimmed;
    }

    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      this.logger.warn(`Discarded invalid return_to URL: ${trimmed}`);
      return undefined;
    }

    const allowedOrigins = this.allowedReturnOrigins(request);
    if (!allowedOrigins.has(url.origin) && !this.isDevReturnToOrigin(url)) {
      this.logger.warn(`Discarded untrusted return_to origin: ${url.origin}`);
      return undefined;
    }

    return url.toString();
  }

  private isDevReturnToOrigin(url: URL): boolean {
    if (this.configService.isProduction) {
      return false;
    }

    if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') {
      return true;
    }

    return url.hostname.endsWith('.vercel.app');
  }

  private allowedReturnOrigins(request: Request): Set<string> {
    const origins = new Set<string>();

    const appUrl = this.configService.get('APP_URL');
    const frontendUrl = this.configService.get('FRONTEND_URL');
    const landingUrl = this.configService.get('LANDING_URL');

    [appUrl, frontendUrl, landingUrl]
      .filter((value): value is string => Boolean(value))
      .forEach((value) => {
        try {
          origins.add(new URL(value).origin);
        } catch {
          // ignore malformed env values
        }
      });

    const host = request.get('host');
    if (host) {
      const forwardedProtoRaw = request.headers['x-forwarded-proto'];
      const forwardedProto = Array.isArray(forwardedProtoRaw)
        ? forwardedProtoRaw[0]
        : forwardedProtoRaw?.split(',')[0];
      const protocol = (forwardedProto || request.protocol || 'https').trim();
      origins.add(`${protocol}://${host}`);
    }

    return origins;
  }

  private withQuery(baseUrl: string, params: Record<string, string>): string {
    const url = new URL(baseUrl, 'http://localhost');
    Object.entries(params).forEach(([key, value]) => {
      url.searchParams.set(key, value);
    });

    if (baseUrl.startsWith('/')) {
      return `${url.pathname}${url.search}${url.hash}`;
    }

    return url.toString();
  }

  private coerceQueryString(value: unknown, fallback?: string | undefined): string | undefined {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed.length > 0) return trimmed;
    }

    if (Array.isArray(value) && typeof value[0] === 'string') {
      const trimmed = value[0].trim();
      if (trimmed.length > 0) return trimmed;
    }

    return fallback;
  }
}
