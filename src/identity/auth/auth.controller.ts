import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpStatus,
  Inject,
  Logger,
  Optional,
  Patch,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { WorkOS } from '@workos-inc/node';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';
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
import { eq, count, and, asc, gt, isNull } from 'drizzle-orm';
import { JITProvisioningService } from '@/identity/session/services/jit-provisioning.service';
import { OnboardingService } from '@/identity/onboarding/onboarding.service';
import {
  SESSION_VALIDATOR,
  type ISessionValidator,
} from '@/identity/session/interfaces/session-validator.interface';
import type {
  PersonalBillingSummary,
  RequestUser,
  VerifiedSessionMetadata,
} from '@/identity/session/types';
import { isBillingV2Enabled } from '@/commerce/billing/billing.types';
import { CaptureSessionProvenanceService } from '@/identity/session/services/capture-session-provenance.service';
import { SessionResolverService } from '@/identity/session/services/session-resolver.service';
import { pickPreferredMembership } from '@/identity/session/services/session-enricher.service';
import {
  OAUTH_TRANSACTION_COOKIE,
  OAUTH_TRANSACTION_HOST_COOKIE,
  OAuthTransactionService,
  type OAuthTransactionState,
} from './oauth-transaction.service';

interface LoginStatePayload {
  /** Gateway HMAC over every other field. Never accepted from a caller. */
  state_mac?: string;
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
  /** One-way desktop installation binding; raw stable IDs never enter gateway. */
  installation_id_sha256?: string;
  oauth_nonce_sha256?: OAuthTransactionState['oauth_nonce_sha256'];
  state_iat?: OAuthTransactionState['state_iat'];
  state_exp?: OAuthTransactionState['state_exp'];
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
  image: string | null;
  organizationId: string | null;
  organizationName: string | null;
  organizationLogoUrl: string | null;
  needsOnboarding: boolean;
  needsPersonalOnboarding: boolean;
  role: string | null;
  jobTitle: string | null;
  briefingProfile: ReturnType<typeof resolveBriefingProfile>;
  timezone: string | null;
  plan?: string | null;
  /** BILLING_V2 only: the user's own plan and gates. */
  billing?: PersonalBillingSummary | null;
}

interface RefreshTokenGrantResponse {
  access_token: string;
  refresh_token?: string;
  user: {
    id: string;
    email: string;
    first_name: string | null;
    last_name: string | null;
  };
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

/** The desktop app's languages. Keep in sync with collabute-desktop src/shared/i18n/languages.ts. */
const APP_LANGUAGES = ['en', 'fa', 'ar'] as const;

const updateLanguageSchema = z.object({
  language: z.enum(APP_LANGUAGES),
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
    @Optional() private readonly captureProvenance?: CaptureSessionProvenanceService,
    @Optional() private readonly sessionResolver?: SessionResolverService,
    @Optional() private readonly oauthTransactions?: OAuthTransactionService,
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
      // Use the same verified, local-first session resolver as protected
      // gateway requests. The former path decoded an unverified JWT and then
      // synchronously called WorkOS for the user and every membership on each
      // dashboard entry, making the first post-login page unnecessarily slow.
      const user = await this.sessionResolver?.resolveUser(token);
      if (!user) {
        return response.status(HttpStatus.UNAUTHORIZED).json({
          error: 'Unauthorized',
          message: 'Token validation failed',
        });
      }

      return response.json({
        user: await this.buildSessionUserInfoFromResolvedUser(user),
      });
    } catch (error) {
      this.logger.error('Session validation error:', error);
      return response.status(HttpStatus.SERVICE_UNAVAILABLE).json({
        error: 'Service Unavailable',
        message: 'Session validation temporarily unavailable',
      });
    }
  }

  private async buildSessionUserInfoFromResolvedUser(
    user: RequestUser,
  ): Promise<SessionUserInfoPayload> {
    const organizationId = user.activeOrganizationId ?? user.membership?.organizationId ?? null;
    const { needsOnboarding, needsPersonalOnboarding } = await this.checkOnboardingStatus(
      user.id,
      organizationId,
      { email: user.email, name: user.name, image: user.image },
    );

    const personalPlans = isBillingV2Enabled();
    // Personal plans: the plan is the user's own, not the organization's.
    let plan: string | null = personalPlans ? (user.personalBilling?.tier ?? 'free') : null;
    let organizationLogoUrl: string | null = null;
    if (organizationId) {
      try {
        const [billingRecord, organizationRecord] = await Promise.all([
          this.drizzle.db
            .select({ currentTier: organizationBilling.currentTier })
            .from(organizationBilling)
            .where(eq(organizationBilling.organizationId, organizationId))
            .limit(1)
            .then(([record]) => record),
          this.drizzle.db
            .select({ logo: organization.logo })
            .from(organization)
            .where(eq(organization.id, organizationId))
            .limit(1)
            .then(([record]) => record),
        ]);
        plan = personalPlans ? plan : (billingRecord?.currentTier ?? null);
        organizationLogoUrl = organizationRecord?.logo ?? null;
      } catch {
        // A session remains valid if optional organization metadata cannot load.
      }
    }

    const timezone = (user as RequestUser & { timezone?: unknown }).timezone;
    const role = user.membership?.role ?? null;
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      image: user.image,
      organizationId,
      organizationName: user.organizationName ?? null,
      organizationLogoUrl,
      needsOnboarding,
      needsPersonalOnboarding,
      role,
      jobTitle: user.jobTitle ?? null,
      briefingProfile: resolveBriefingProfile({
        jobTitle: user.jobTitle ?? null,
        membershipRole: role,
      }),
      timezone: typeof timezone === 'string' ? timezone : null,
      plan,
      ...(personalPlans ? { billing: user.personalBilling ?? null } : {}),
    };
  }

  @Patch('timezone')
  async updateTimezone(@CurrentUser() user: RequestUser, @Body() body: { timezone?: string }) {
    const parsed = updateTimezoneSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues);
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

  /**
   * The user's app language. Meeting overviews and titles are written in it,
   * so an explicit English choice overrides an organization's Persian default.
   */
  @Patch('language')
  async updateLanguage(@CurrentUser() user: RequestUser, @Body() body: { language?: string }) {
    const parsed = updateLanguageSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues);
    }

    await this.drizzle.db
      .update(userTable)
      .set({ appLanguage: parsed.data.language })
      .where(eq(userTable.id, user.id));

    return { success: true, language: parsed.data.language };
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

  /**
   * The Vercel dashboard completes its own WorkOS callback so it can write
   * host-only HttpOnly cookies. It then calls this protected endpoint from the
   * server with the newly-issued bearer token, allowing the gateway to create
   * the trusted WEB capture record required by the meeting-capture service.
   */
  @Post('web/capture-provenance')
  async establishWebCaptureProvenance(@Req() request: Request, @Res() response: Response) {
    const authHeader = request.headers.authorization;
    if (!authHeader?.startsWith('Bearer ') || authHeader.length <= 'Bearer '.length) {
      return response.status(HttpStatus.UNAUTHORIZED).json({
        error: 'Unauthorized',
        code: 'AUTHENTICATION_REQUIRED',
        message: 'A current session token is required.',
      });
    }

    if (!this.captureProvenance) {
      this.logger.error('Capture provenance bootstrap requested but the service is unavailable');
      return response.status(HttpStatus.SERVICE_UNAVAILABLE).json({
        error: 'Service Unavailable',
        code: 'CAPTURE_PROVENANCE_UNAVAILABLE',
        message: 'Trusted meeting capture is temporarily unavailable.',
      });
    }

    try {
      const accessToken = authHeader.slice('Bearer '.length);
      await this.captureProvenance.establishFromVerifiedCallback({
        accessToken,
        surface: 'WEB',
      });
      this.sessionResolver?.invalidate(accessToken);
      return response.status(HttpStatus.NO_CONTENT).send();
    } catch {
      this.logger.warn('Capture provenance bootstrap rejected for a web session');
      return response.status(HttpStatus.FORBIDDEN).json({
        error: 'Forbidden',
        code: 'CAPTURE_PROVENANCE_REJECTED',
        message: 'A trusted meeting capture session could not be established.',
      });
    }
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

    const prompt = this.coerceQueryString(request.query.prompt);
    if (prompt === 'login') {
      authUrl.searchParams.set('prompt', 'login');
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
      const hasDesktopPkceInput = [
        request.query.state,
        request.query.code_challenge,
        request.query.code_challenge_method,
      ].some((value) => value !== undefined);
      if (client === 'desktop' && !hasDesktopPkceInput) {
        this.logger.warn('Bare desktop login redirected to the web sign-in flow');
        return response.redirect(this.defaultWebLoginUrl());
      }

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

    const oauthTransaction = this.oauthTransactions
      ? await this.oauthTransactions.issue(client)
      : undefined;
    if (client === 'web' && oauthTransaction) {
      response.cookie(this.oauthTransactionCookieName(), oauthTransaction.browserNonce, {
        httpOnly: true,
        secure: this.configService.isProduction,
        sameSite: 'lax',
        path: '/',
        maxAge: oauthTransaction.state_exp - oauthTransaction.state_iat,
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
          ...(oauthTransaction
            ? {
                oauth_nonce_sha256: oauthTransaction.oauth_nonce_sha256,
                state_iat: oauthTransaction.state_iat,
                state_exp: oauthTransaction.state_exp,
              }
            : {}),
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
    const browserNonce =
      typeof request.cookies?.[this.oauthTransactionCookieName()] === 'string'
        ? request.cookies[this.oauthTransactionCookieName()]
        : undefined;
    response.clearCookie?.(this.oauthTransactionCookieName(), {
      path: '/',
      httpOnly: true,
      secure: this.configService.isProduction,
      sameSite: 'lax',
    });

    if (!loginState) {
      this.logger.warn(`${client} callback rejected: missing or tampered OAuth state`);
      if (client === 'web') {
        return response.status(HttpStatus.BAD_REQUEST).json({
          error: 'invalid_state',
          message: 'Authentication state was invalid',
        });
      }
      return response.redirect(
        `${flow.scheme}://auth/callback?error=invalid_state&message=Authentication state was invalid`,
      );
    }

    if (this.oauthTransactions) {
      const consumed = await this.oauthTransactions.consume({
        client,
        nonceSha256: loginState.oauth_nonce_sha256 ?? '',
        issuedAt: loginState.state_iat ?? 0,
        expiresAt: loginState.state_exp ?? 0,
        browserNonce,
        requireBrowserBinding: client === 'web',
      });
      if (!consumed) {
        this.logger.warn(`${client} callback rejected: OAuth transaction was invalid or replayed`);
        if (client === 'web') {
          return response.status(HttpStatus.BAD_REQUEST).json({
            error: 'invalid_state',
            message: 'Authentication state was invalid or expired',
          });
        }
        return response.redirect(
          `${flow.scheme}://auth/callback?error=invalid_state&message=Authentication state was invalid or expired`,
        );
      }
    }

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
        this.logger.error(`WorkOS token exchange failed with status ${tokenResponse.status}`);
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

      const userName =
        [tokenData.user.first_name, tokenData.user.last_name].filter(Boolean).join(' ') || null;
      const profileImage = await this.resolveWorkOSProfileImage(tokenData.user.id);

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
              name: userName,
              image: profileImage,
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

      const userProfile = {
        email: tokenData.user.email,
        name: userName,
        image: profileImage,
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

      let captureSetupUnavailable = false;
      let captureTrusted = false;
      if (client === 'web') {
        captureTrusted = await this.establishCaptureProvenance(tokenData.access_token, 'WEB');
        captureSetupUnavailable = !captureTrusted;
      } else if (
        (client === 'desktop' || client === 'desktop-dev') &&
        loginState.installation_id_sha256
      ) {
        captureTrusted = await this.establishCaptureProvenance(
          tokenData.access_token,
          'DESKTOP',
          loginState.installation_id_sha256,
        );
        captureSetupUnavailable = !captureTrusted;
      }

      const encodedUser = Buffer.from(JSON.stringify(sessionUserInfo)).toString('base64url');

      if (returnTo || client === 'web') {
        this.setSessionCookie(response, tokenData.access_token);
        const destination = returnTo ?? this.defaultWebReturnTo(request);
        return response.redirect(
          captureSetupUnavailable
            ? this.withQuery(destination, {
                capture_setup_unavailable: 'true',
                capture_setup_retry: 'true',
              })
            : destination,
        );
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
          userPayload: JSON.stringify({
            ...sessionUserInfo,
            captureCapability: {
              trusted: captureTrusted,
              setupUnavailable: captureSetupUnavailable,
              setupRetry: captureSetupUnavailable,
            },
          }),
          expiresAt: new Date(Date.now() + EXCHANGE_CODE_TTL_MS),
        });

        const clientState =
          client === 'mobile' ? (loginState.mobile_state ?? '') : (loginState.desktop_state ?? '');
        let successUrl =
          `${flow.scheme}://auth/callback?exchange_code=${encodeURIComponent(exchangeCode)}` +
          (clientState ? `&state=${encodeURIComponent(clientState)}` : '');
        if (captureSetupUnavailable) {
          successUrl += '&capture_setup_unavailable=true&capture_setup_retry=true';
        }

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
    const sessionId = await this.extractWorkOSSessionId(request);
    if (sessionId) {
      try {
        await this.captureProvenance?.revokeByVerifiedSid(sessionId);
      } catch {
        this.logger.error('Logout blocked because capture provenance revocation was not confirmed');
        return response.status(HttpStatus.SERVICE_UNAVAILABLE).json({
          error: 'Logout temporarily unavailable',
          message: 'Session revocation could not be confirmed; please retry',
        });
      }
      try {
        await this.workos.userManagement.revokeSession({ sessionId });
      } catch (error) {
        this.logger.warn(`Failed to revoke WorkOS session: ${String(error)}`);
      }
    }

    response.clearCookie('wos-session', {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: this.configService.isProduction,
    });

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
        .where(and(eq(member.userId, resolvedUserId), eq(organization.onboardingCompleted, true)))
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

  private async resolveWorkOSProfileImage(workosUserId: string): Promise<string | null> {
    try {
      const workosUser = await this.workos.userManagement.getUser(workosUserId);
      return workosUser.profilePictureUrl ?? null;
    } catch (error) {
      this.logger.debug(
        `Could not fetch WorkOS profile image for ${workosUserId}: ${String(error)}`,
      );
      return null;
    }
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
    const profileImage =
      input.image ?? (await this.resolveWorkOSProfileImage(input.workosUserId));
    const userInfo = {
      email: input.email,
      name: input.name,
      image: profileImage,
    };

    if (input.organizationId) {
      try {
        const provisioned = await this.jitProvisioning.provisionUser(
          input.workosUserId,
          input.email,
          input.name,
          profileImage,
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
    let organizationLogoUrl: string | null = null;
    if (input.organizationId) {
      try {
        const [memberRecord] = await this.drizzle.db
          .select({
            role: member.role,
            timezone: userTable.timezone,
            jobTitle: userTable.jobTitle,
            organizationLogoUrl: organization.logo,
          })
          .from(member)
          .innerJoin(userTable, eq(userTable.id, member.userId))
          .innerJoin(organization, eq(organization.id, member.organizationId))
          .where(
            and(eq(member.organizationId, input.organizationId), eq(member.userId, resolvedUserId)),
          )
          .limit(1);
        userRole = memberRecord?.role ?? null;
        userTimezone = memberRecord?.timezone ?? null;
        userJobTitle = memberRecord?.jobTitle ?? null;
        organizationLogoUrl = memberRecord?.organizationLogoUrl ?? null;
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

    let resolvedImage = profileImage;
    try {
      const [userRecord] = await this.drizzle.db
        .select({ image: userTable.image })
        .from(userTable)
        .where(eq(userTable.id, resolvedUserId))
        .limit(1);
      resolvedImage = userRecord?.image ?? profileImage;
    } catch {
      // Fall back to the WorkOS-derived image when the DB read fails.
    }

    return {
      id: resolvedUserId,
      email: input.email,
      name: input.name,
      image: resolvedImage,
      organizationId: input.organizationId,
      organizationName: input.organizationName,
      organizationLogoUrl,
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

  /**
   * Keep the browser session payload on the same workspace chosen by request
   * session enrichment. WorkOS returns memberships in API order, which is not
   * an active-workspace decision and can put a subscribed multi-org user in a
   * duplicate free workspace. The local membership/billing data is canonical;
   * WorkOS remains the fallback for a user who has not been provisioned yet.
   */
  private async resolvePreferredSessionOrganization(
    workosUserId: string,
    workosMemberships: Array<{ organizationId: string; organizationName?: string | null }>,
  ): Promise<{ organizationId: string; organizationName: string | null } | null> {
    const workosFallback = workosMemberships[0]
      ? {
          organizationId: workosMemberships[0].organizationId,
          organizationName: workosMemberships[0].organizationName ?? null,
        }
      : null;

    try {
      const resolvedUserId =
        (await this.jitProvisioning.resolveUserId(workosUserId)) ?? workosUserId;
      const membershipRows = await this.drizzle.db
        .select({
          id: member.id,
          organizationId: member.organizationId,
          role: member.role,
          createdAt: member.createdAt,
          billingStatus: organizationBilling.status,
          billingTier: organizationBilling.currentTier,
          organizationName: organization.name,
        })
        .from(member)
        .leftJoin(
          organizationBilling,
          eq(organizationBilling.organizationId, member.organizationId),
        )
        .leftJoin(organization, eq(organization.id, member.organizationId))
        .where(eq(member.userId, resolvedUserId))
        .limit(50);

      const preferred = pickPreferredMembership(membershipRows);
      if (preferred) {
        return {
          organizationId: preferred.organizationId,
          organizationName: preferred.organizationName ?? null,
        };
      }
    } catch (error) {
      this.logger.warn('Could not resolve preferred session organization:', error);
    }

    return workosFallback;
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
    const computedChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
    const records = await this.drizzle.db
      .delete(mobileAuthExchangeCodes)
      .where(
        and(
          eq(mobileAuthExchangeCodes.codeHash, codeHash),
          eq(mobileAuthExchangeCodes.codeChallenge, computedChallenge),
          eq(mobileAuthExchangeCodes.codeChallengeMethod, 'S256'),
          isNull(mobileAuthExchangeCodes.consumedAt),
          gt(mobileAuthExchangeCodes.expiresAt, new Date()),
        ),
      )
      .returning();
    const record = records.length === 1 ? records[0] : undefined;

    if (!record) {
      return response.status(HttpStatus.UNAUTHORIZED).json({
        error: 'Unauthorized',
        message: 'exchange_code is invalid or expired',
      });
    }

    let user: Record<string, unknown> = {};
    try {
      user = JSON.parse(record.userPayload) as Record<string, unknown>;
    } catch {
      this.logger.warn('Stored user_payload was not JSON — returning empty user');
    }

    const capability =
      user.captureCapability && typeof user.captureCapability === 'object'
        ? (user.captureCapability as {
            trusted?: boolean;
            setupUnavailable?: boolean;
            setupRetry?: boolean;
          })
        : {};
    const { captureCapability: _internalCapability, ...publicUser } = user;
    return response.json({
      token: record.accessToken,
      refreshToken: record.refreshToken,
      user: publicUser,
      captureTrusted: capability.trusted === true,
      captureSetupUnavailable: capability.setupUnavailable === true,
      captureSetupRetry: capability.setupRetry === true,
    });
  }

  @Post('token/refresh')
  @Public()
  async refreshToken(
    @Body() body: { refreshToken: string },
    @Res() response: Response,
    @Req() request?: Request,
  ) {
    const { refreshToken } = body;
    const currentAccessToken = request?.headers.authorization?.startsWith('Bearer ')
      ? request.headers.authorization.slice(7)
      : undefined;
    const currentSession = currentAccessToken
      ? await this.sessionValidator.getVerifiedSessionMetadata(currentAccessToken)
      : null;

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
        // The body only carries WorkOS error codes (e.g. invalid_grant), never
        // tokens. Without it, terminal and transient failures are
        // indistinguishable in production logs.
        this.logger.warn(
          `Token refresh failed with status ${tokenResponse.status} (${invalidRefreshToken ? 'terminal' : 'retryable'}): ${errorBody.slice(0, 500)}`,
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

      const tokenData = (await tokenResponse.json()) as RefreshTokenGrantResponse;

      this.logger.log(`Token refreshed: ${tokenData.user.email}`);

      // From here on the refresh token the client sent is already spent at
      // WorkOS. Anything that fails below must still hand back the rotated
      // tokens: a 5xx here leaves the client holding a token that is
      // terminally invalid once the 30s replay grace elapses, forcing sign-in.
      const [sessionUserInfo, capture] = await Promise.all([
        this.enrichRefreshedSessionUser(tokenData).catch((error: unknown) => {
          this.logger.error(
            'Token refresh enrichment failed after rotation; returning tokens without user payload:',
            error,
          );
          return undefined;
        }),
        this.resolveRefreshedCaptureState(currentSession, tokenData.access_token),
      ]);

      return response.json({
        token: tokenData.access_token,
        refreshToken: tokenData.refresh_token,
        ...(sessionUserInfo ? { user: sessionUserInfo } : {}),
        ...capture,
      });
    } catch (error) {
      this.logger.error('Token refresh error:', error);
      return response.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
        error: 'Internal Server Error',
        message: 'Failed to refresh token',
      });
    }
  }

  private async enrichRefreshedSessionUser(
    tokenData: RefreshTokenGrantResponse,
  ): Promise<SessionUserInfoPayload> {
    const userName =
      [tokenData.user.first_name, tokenData.user.last_name].filter(Boolean).join(' ') || null;
    const profileImage = await this.resolveWorkOSProfileImage(tokenData.user.id);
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
      this.logger.warn(
        'Could not fetch organization memberships during token refresh:',
        membershipError,
      );
    }

    return this.buildSessionUserInfo({
      workosUserId: tokenData.user.id,
      email: tokenData.user.email,
      name: userName,
      image: profileImage,
      organizationId,
      organizationName,
      logContext: 'token refresh',
    });
  }

  private async resolveRefreshedCaptureState(
    currentSession: VerifiedSessionMetadata | null,
    nextAccessToken: string,
  ): Promise<{
    captureTrusted: boolean;
    captureReauthRequired: boolean;
    captureReauthReason: string | null;
  }> {
    let captureTrusted = false;
    let captureReauthRequired = !currentSession;
    let captureReauthReason: string | null = currentSession ? null : 'CURRENT_SESSION_REQUIRED';
    if (this.captureProvenance) {
      try {
        const nextSession = await this.sessionValidator.getVerifiedSessionMetadata(nextAccessToken);
        if (!currentSession) {
          captureReauthRequired = true;
          captureReauthReason = 'CURRENT_SESSION_REQUIRED';
        } else if (!nextSession) {
          captureReauthRequired = true;
          captureReauthReason = 'REFRESHED_SESSION_INVALID';
        } else if (
          currentSession.userId !== nextSession.userId ||
          currentSession.organizationId !== nextSession.organizationId
        ) {
          captureReauthRequired = true;
          captureReauthReason = 'SESSION_IDENTITY_CHANGED';
        } else if (currentSession.sid !== nextSession.sid) {
          captureReauthRequired = true;
          captureReauthReason = 'SESSION_FAMILY_CHANGED';
        } else {
          const requiresContinuity = await this.captureProvenance.requiresTrustedContinuity(
            currentSession.sid,
          );
          if (requiresContinuity) {
            const extended = await this.captureProvenance.rotateVerifiedSid({
              currentVerifiedSid: currentSession.sid,
              nextVerifiedSid: currentSession.sid,
              nextExpiresAt: nextSession.expiresAt,
              // The old access token was verified at request entry and the
              // refreshed token preserves its exact SID and identity. WorkOS
              // and membership lookups can cross the provenance expiry while
              // this request is in flight, so allow that narrow stable-SID
              // race to renew instead of permanently losing capture trust.
              allowExpiredStableSidRefresh: true,
            });
            if (!extended) throw new Error('Trusted capture provenance disappeared');
            captureTrusted = true;
            captureReauthRequired = false;
            captureReauthReason = null;
          }
        }
      } catch {
        this.logger.warn('Capture session provenance was not extended during token refresh');
        captureReauthRequired = true;
        captureReauthReason = 'PROVENANCE_CAS_FAILED';
      }
    }
    return { captureTrusted, captureReauthRequired, captureReauthReason };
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
      if (client !== 'mobile' && loginState.installation_id_sha256) {
        query.set('installation_id_sha256', loginState.installation_id_sha256);
      }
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
        installation_id_sha256?: string;
      }
    | undefined {
    const challenge = this.coerceQueryString(request.query.code_challenge);
    const method = this.coerceQueryString(request.query.code_challenge_method) ?? 'S256';
    const desktopState = this.coerceQueryString(request.query.state);
    const rawInstallationId = this.coerceQueryString(request.query.installation_id);
    const installationIdSha256 = this.coerceQueryString(request.query.installation_id_sha256);

    if (!challenge || !desktopState || method !== 'S256') return undefined;
    if (!/^[A-Za-z0-9_-]{43}$/.test(challenge)) return undefined;
    if (desktopState.length < 22 || desktopState.length > 128) return undefined;
    if (
      rawInstallationId ||
      (installationIdSha256 && !/^[0-9a-f]{64}$/.test(installationIdSha256))
    ) {
      return undefined;
    }

    return {
      code_challenge: challenge,
      code_challenge_method: 'S256',
      desktop_state: desktopState,
      ...(installationIdSha256 ? { installation_id_sha256: installationIdSha256 } : {}),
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
    const { state_mac: _ignored, ...unsigned } = payload;
    const canonical = JSON.stringify(unsigned);
    const stateMac = createHmac('sha256', this.loginStateSecret())
      .update(canonical)
      .digest('base64url');
    return Buffer.from(JSON.stringify({ ...unsigned, state_mac: stateMac })).toString('base64url');
  }

  private decodeLoginState(state: string | undefined): LoginStatePayload | null {
    if (!state) return null;

    try {
      const parsed = JSON.parse(
        Buffer.from(state, 'base64url').toString('utf-8'),
      ) as LoginStatePayload;
      if (!parsed || typeof parsed !== 'object') return null;
      const { state_mac: stateMac, ...unsigned } = parsed;
      if (typeof stateMac !== 'string') return null;
      const expected = createHmac('sha256', this.loginStateSecret())
        .update(JSON.stringify(unsigned))
        .digest('base64url');
      const actualBuffer = Buffer.from(stateMac);
      const expectedBuffer = Buffer.from(expected);
      if (
        actualBuffer.length !== expectedBuffer.length ||
        !timingSafeEqual(actualBuffer, expectedBuffer)
      ) {
        this.logger.warn('OAuth state integrity check failed');
        return null;
      }
      return unsigned;
    } catch {
      return null;
    }
  }

  private loginStateSecret(): string {
    return this.configService.get('WORKOS_COOKIE_PASSWORD');
  }

  private oauthTransactionCookieName(): string {
    return this.configService.isProduction
      ? OAUTH_TRANSACTION_HOST_COOKIE
      : OAUTH_TRANSACTION_COOKIE;
  }

  private async establishCaptureProvenance(
    accessToken: string,
    surface: 'WEB' | 'DESKTOP',
    installationIdSha256?: string,
  ): Promise<boolean> {
    if (!this.captureProvenance) return false;
    try {
      await this.captureProvenance.establishFromVerifiedCallback({
        accessToken,
        surface,
        installationIdSha256,
      });
      this.logger.log(`Capture session provenance established for ${surface}`);
      return true;
    } catch {
      // Authentication remains backward compatible, but downstream receives
      // LEGACY and therefore cannot pair the browser companion from this session.
      this.logger.warn(`Capture session provenance unavailable for ${surface}; using LEGACY`);
      return false;
    }
  }

  private defaultWebReturnTo(_request: Request): string {
    const landingUrl = this.configService.get('LANDING_URL') ?? 'https://collabute.ai';
    try {
      return new URL('/app', landingUrl).toString();
    } catch {
      return 'https://collabute.ai/app';
    }
  }

  private defaultWebLoginUrl(): string {
    const landingUrl = this.configService.get('LANDING_URL') ?? 'https://collabute.ai';
    try {
      return new URL('/login', landingUrl).toString();
    } catch {
      return 'https://collabute.ai/login';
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
