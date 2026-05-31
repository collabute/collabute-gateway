import {
  Controller,
  Post,
  Body,
  Headers,
  Logger,
  HttpStatus,
  HttpException,
  Inject,
} from '@nestjs/common';
import { ConfigService } from '@/core/config/config.service';
import { Public } from '@/core/common/decorators/public.decorator';
import {
  SESSION_VALIDATOR,
  SESSION_ENRICHER,
  type ISessionValidator,
  type ISessionEnricher,
} from '@/identity/session/interfaces/session-validator.interface';

interface ValidateTokenRequest {
  token: string;
}

interface ValidateTokenResponse {
  userId: string;
  organizationId: string | null;
}

/**
 * Internal authentication controller for service-to-service communication.
 * These endpoints are protected by INTERNAL_SERVICE_KEY and should only be
 * accessible from within the internal network (behind firewall).
 */
@Controller('internal/auth')
export class InternalAuthController {
  private readonly logger = new Logger(InternalAuthController.name);

  constructor(
    private readonly configService: ConfigService,
    @Inject(SESSION_VALIDATOR)
    private readonly sessionValidator: ISessionValidator,
    @Inject(SESSION_ENRICHER)
    private readonly sessionEnricher: ISessionEnricher,
  ) {}

  /**
   * POST /internal/auth/validate
   * Validates a token and returns user information.
   * Used by other services (e.g., meeting service) to validate WebSocket connections.
   *
   * Headers:
   *   x-internal-key: The internal service key for authentication
   *
   * Body:
   *   { token: string }
   *
   * Response:
   *   { userId: string, organizationId: string | null }
   */
  @Post('validate')
  @Public()
  async validateToken(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Body() body: ValidateTokenRequest,
  ): Promise<ValidateTokenResponse> {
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

    // Validate token
    if (!body.token) {
      throw new HttpException('Token is required', HttpStatus.BAD_REQUEST);
    }

    try {
      const sessionUser = await this.sessionValidator.validateSession(body.token);

      if (!sessionUser) {
        this.logger.debug('Token validation failed - invalid or expired token');
        throw new HttpException('Invalid or expired token', HttpStatus.UNAUTHORIZED);
      }

      // Enrich to get activeOrganizationId from DB (not just WorkOS token)
      const enrichedUser = await this.sessionEnricher.enrichUser(sessionUser);
      if (!enrichedUser) {
        this.logger.debug('Token validation failed - user enrichment failed');
        throw new HttpException('User not found', HttpStatus.UNAUTHORIZED);
      }

      this.logger.debug(
        `Token validated for user: ${enrichedUser.id} (activeOrg=${enrichedUser.activeOrganizationId ?? 'none'})`,
      );

      return {
        userId: enrichedUser.id,
        organizationId:
          enrichedUser.activeOrganizationId ??
          enrichedUser.membership?.organizationId ??
          sessionUser.organizationId ??
          null,
      };
    } catch (error) {
      if (error instanceof HttpException) {
        throw error;
      }

      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(`Token validation error: ${message}`);
      throw new HttpException('Token validation failed', HttpStatus.UNAUTHORIZED);
    }
  }
}
