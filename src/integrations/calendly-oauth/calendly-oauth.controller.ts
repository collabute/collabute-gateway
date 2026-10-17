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
import { CalendlyOAuthService } from './calendly-oauth.service';

interface GetAccessTokenRequest {
  userId: string;
}

interface AuthUrlRequest {
  returnUri?: string;
}

@Controller('api/calendly-oauth')
export class CalendlyOAuthController {
  constructor(
    private readonly calendlyOAuth: CalendlyOAuthService,
    private readonly config: ConfigService,
  ) {}

  @Post('auth-url')
  async getAuthUrl(@CurrentUser() user: RequestUser, @Body() body: AuthUrlRequest = {}) {
    const configurationError = this.calendlyOAuth.getConfigurationError();
    if (configurationError) {
      throw new HttpException(configurationError, HttpStatus.SERVICE_UNAVAILABLE);
    }

    const returnUri = body?.returnUri;
    if (returnUri && !this.calendlyOAuth.isAllowedReturnUri(returnUri)) {
      throw new HttpException('returnUri is not allowed', HttpStatus.BAD_REQUEST);
    }

    return this.calendlyOAuth.getAuthUrl(
      user.id,
      user.activeOrganizationId ?? user.membership?.organizationId ?? undefined,
      returnUri,
    );
  }

  @Get('oauth/callback')
  @Public()
  async handleOAuthCallback(
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('error') error: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    res.redirect(await this.calendlyOAuth.handleOAuthCallback({ code, state, error }));
  }

  @Get('status')
  async getStatus(@CurrentUser() user: RequestUser) {
    return this.calendlyOAuth.getStatus(user.id);
  }

  @Post('disconnect')
  async disconnect(@CurrentUser() user: RequestUser) {
    await this.calendlyOAuth.disconnect(user.id);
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

    if (!body?.userId) {
      throw new HttpException('userId is required', HttpStatus.BAD_REQUEST);
    }

    return this.calendlyOAuth.getAccessToken(body.userId);
  }
}
