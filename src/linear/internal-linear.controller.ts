import { Controller, Get, Headers, HttpException, HttpStatus } from '@nestjs/common';
import { Public } from '@/common/decorators/public.decorator';
import { ConfigService } from '@/config/config.service';
import { LinearOAuthService } from './linear-oauth.service';

/**
 * Internal Linear status endpoint for service-to-service calls.
 * Meeting service uses this to check if Linear is connected before showing task preview.
 * Uses gateway's database (source of truth for OAuth) instead of task service.
 */
@Controller('internal/linear')
@Public()
export class InternalLinearController {
  constructor(
    private readonly configService: ConfigService,
    private readonly oauthService: LinearOAuthService,
  ) {}

  @Get('status')
  async getStatus(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Headers('x-organization-id') organizationId: string | undefined,
  ): Promise<{ isConnected: boolean }> {
    const expectedKey = this.configService.get<string>('INTERNAL_SERVICE_KEY');
    if (!expectedKey || internalKey !== expectedKey) {
      throw new HttpException('Unauthorized', HttpStatus.UNAUTHORIZED);
    }
    if (!organizationId) {
      throw new HttpException('Organization ID required', HttpStatus.BAD_REQUEST);
    }

    const status = await this.oauthService.getWorkspaceStatus(organizationId);
    return { isConnected: status.isConnected };
  }
}
