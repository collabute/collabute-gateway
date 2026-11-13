import { Controller, Get, HttpStatus, Logger, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Public } from '@/core/common/decorators/public.decorator';
import { ConfigService } from '@/core/config/config.service';
import type { RequestUser } from '@/identity/session/types';
import { AppSumoLicensingService } from './appsumo-licensing.service';
import { fetchAppSumoLicense } from './appsumo-oauth.client';
import {
  APPSUMO_CLAIM_COOKIE,
  APPSUMO_CLAIM_PATH,
  APPSUMO_CLAIM_TTL_MS,
  APPSUMO_REDIRECT_PATH,
} from './appsumo.types';

const CLAIM_COOKIE_PATH = '/api/appsumo';
const SIGN_IN_PATH = `/api/auth/web/login?${new URLSearchParams({
  return_to: APPSUMO_CLAIM_PATH,
  screen_hint: 'sign-up',
}).toString()}`;

function page(title: string, message: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title></head><body style="font-family: -apple-system, system-ui, sans-serif; max-width: 32rem; margin: 15vh auto; padding: 0 1.5rem; line-height: 1.5"><h1 style="font-size: 1.4rem">${title}</h1><p>${message}</p></body></html>`;
}

const RETRY = 'Go back to AppSumo and click Activate again.';

/**
 * AppSumo OAuth redirect (licensing__connect). AppSumo validates the URL with a
 * bare GET that must answer 200; a real activation arrives with ?code. Every
 * redirect goes to a fixed path, never to a location taken from the query.
 */
@Controller('api/appsumo')
export class AppSumoOAuthController {
  private readonly logger = new Logger(AppSumoOAuthController.name);

  constructor(
    private readonly configService: ConfigService,
    private readonly licensing: AppSumoLicensingService,
  ) {}

  @Get('oauth/redirect')
  @Public()
  async redirect(@Req() request: Request, @Res() response: Response) {
    const code = typeof request.query.code === 'string' ? request.query.code.trim() : '';
    if (!code) {
      return this.send(
        response,
        HttpStatus.OK,
        'Collabute',
        'Collabute is ready to activate AppSumo licenses.',
      );
    }

    const clientId = this.configService.get('APPSUMO_CLIENT_ID');
    const clientSecret = this.configService.get('APPSUMO_CLIENT_SECRET');
    const appUrl = this.configService.get('APP_URL');
    if (!clientId || !clientSecret || !appUrl) {
      this.logger.error(
        'AppSumo OAuth redirect hit without APPSUMO_CLIENT_ID, APPSUMO_CLIENT_SECRET or APP_URL',
      );
      return this.send(
        response,
        HttpStatus.SERVICE_UNAVAILABLE,
        'Activation is unavailable',
        `AppSumo activation isn't available right now. ${RETRY}`,
      );
    }

    let licenseKey: string;
    let licenseStatus: string | null;
    try {
      const license = await fetchAppSumoLicense(code, {
        clientId,
        clientSecret,
        redirectUri: new URL(APPSUMO_REDIRECT_PATH, appUrl).toString(),
      });
      licenseKey = license.licenseKey;
      licenseStatus = license.status;
    } catch (error) {
      this.logger.warn(
        `AppSumo OAuth exchange failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return this.send(
        response,
        HttpStatus.BAD_GATEWAY,
        "We couldn't confirm your license",
        `AppSumo didn't confirm your license. ${RETRY}`,
      );
    }

    if (licenseStatus === 'deactivated') {
      return this.send(
        response,
        HttpStatus.FORBIDDEN,
        'This license is no longer active',
        'AppSumo reports this license as deactivated, so it can’t be linked to a Collabute account. Contact support@collabute.com if you think this is wrong.',
      );
    }

    const token = await this.licensing.startClaim(licenseKey);
    response.cookie(APPSUMO_CLAIM_COOKIE, token, {
      httpOnly: true,
      secure: this.configService.isProduction,
      sameSite: 'lax',
      path: CLAIM_COOKIE_PATH,
      maxAge: APPSUMO_CLAIM_TTL_MS,
    });
    return response.redirect(APPSUMO_CLAIM_PATH);
  }

  /** Links the license once the browser is signed in; sends new and returning users through the existing sign-in. */
  @Get('claim')
  @Public()
  async claim(@Req() request: Request, @Res() response: Response) {
    const cookie: unknown = request.cookies?.[APPSUMO_CLAIM_COOKIE];
    const token = typeof cookie === 'string' ? cookie : '';
    if (!token || !(await this.licensing.findClaim(token))) {
      return this.send(response, HttpStatus.BAD_REQUEST, 'This activation link has expired', RETRY);
    }

    const user = request.user as RequestUser | undefined;
    if (!user?.id) {
      return response.redirect(SIGN_IN_PATH);
    }

    const result = await this.licensing.completeClaim(token, {
      id: user.id,
      activeOrganizationId: user.activeOrganizationId ?? null,
    });
    response.clearCookie(APPSUMO_CLAIM_COOKIE, { path: CLAIM_COOKIE_PATH });

    if (result.outcome === 'taken') {
      return this.send(
        response,
        HttpStatus.CONFLICT,
        'This license is already in use',
        'This AppSumo license is linked to another Collabute account. Sign in with that account, or contact support@collabute.com.',
      );
    }
    if (result.outcome === 'invalid') {
      return this.send(response, HttpStatus.BAD_REQUEST, 'This activation link has expired', RETRY);
    }
    return response.redirect(this.successUrl());
  }

  private successUrl(): string {
    const landingUrl = this.configService.get('LANDING_URL') ?? 'https://collabute.ai';
    const url = new URL('/app', landingUrl);
    url.searchParams.set('appsumo', 'activated');
    return url.toString();
  }

  private send(response: Response, status: HttpStatus, title: string, message: string) {
    return response.status(status).type('html').send(page(title, message));
  }
}
