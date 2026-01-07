import { Controller, Post, Body, Headers, Logger, HttpStatus, HttpException } from '@nestjs/common';
import { ConfigService } from '@/config/config.service';
import { Public } from '@/common/decorators/public.decorator';
import { GoogleCalendarService } from './google-calendar.service';
import type { GetAccessTokenRequest, GetAccessTokenResponse } from './google.types';

/**
 * Internal Google Calendar controller for service-to-service communication.
 * These endpoints are protected by INTERNAL_SERVICE_KEY and should only be
 * accessible from within the internal network.
 */
@Controller('internal/integrations/google-calendar')
export class InternalGoogleController {
  private readonly logger = new Logger(InternalGoogleController.name);

  constructor(
    private readonly configService: ConfigService,
    private readonly calendarService: GoogleCalendarService,
  ) {}

  /**
   * POST /internal/integrations/google-calendar/access-token
   * Returns a valid access token for the specified user.
   * Used by meeting-service to fetch calendar events.
   *
   * Headers:
   *   x-internal-key: The internal service key for authentication
   *
   * Body:
   *   { userId: string }
   *
   * Response:
   *   { accessToken: string, expiresAt: string }
   */
  @Post('access-token')
  @Public()
  async getAccessToken(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Body() body: GetAccessTokenRequest,
  ): Promise<GetAccessTokenResponse> {
    // Validate internal service key
    const expectedKey = this.configService.get('INTERNAL_SERVICE_KEY');

    if (!expectedKey) {
      this.logger.error('INTERNAL_SERVICE_KEY not configured');
      throw new HttpException(
        'Internal authentication not configured',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    if (!internalKey || internalKey !== expectedKey) {
      this.logger.warn('Invalid internal service key provided');
      throw new HttpException('Unauthorized', HttpStatus.UNAUTHORIZED);
    }

    if (!body.userId) {
      throw new HttpException('userId is required', HttpStatus.BAD_REQUEST);
    }

    const result = await this.calendarService.getAccessToken(body.userId);

    if (!result) {
      throw new HttpException(
        'No valid Google Calendar connection found for user',
        HttpStatus.NOT_FOUND,
      );
    }

    this.logger.debug(`Access token retrieved for user ${body.userId}`);

    return {
      accessToken: result.accessToken,
      expiresAt: result.expiresAt.toISOString(),
    };
  }

  /**
   * POST /internal/integrations/google-calendar/status
   * Returns the connection status for a user.
   * Used by other services to check if calendar sync is available.
   *
   * Headers:
   *   x-internal-key: The internal service key for authentication
   *
   * Body:
   *   { userId: string }
   */
  @Post('status')
  @Public()
  async getStatus(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Body() body: { userId: string },
  ) {
    // Validate internal service key
    const expectedKey = this.configService.get('INTERNAL_SERVICE_KEY');

    if (!expectedKey) {
      throw new HttpException(
        'Internal authentication not configured',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    if (!internalKey || internalKey !== expectedKey) {
      throw new HttpException('Unauthorized', HttpStatus.UNAUTHORIZED);
    }

    if (!body.userId) {
      throw new HttpException('userId is required', HttpStatus.BAD_REQUEST);
    }

    const status = await this.calendarService.getConnectionStatus(body.userId);
    return status;
  }
}
