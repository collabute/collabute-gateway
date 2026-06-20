import { Body, Controller, Get, Headers, HttpException, HttpStatus, Post } from '@nestjs/common';
import { Public } from '@/core/common/decorators/public.decorator';
import { ConfigService } from '@/core/config/config.service';
import { LinearOAuthService } from './linear-oauth.service';

/**
 * Internal Linear endpoints for service-to-service calls.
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
    this.validateInternalKey(internalKey);
    if (!organizationId) {
      throw new HttpException('Organization ID required', HttpStatus.BAD_REQUEST);
    }

    const status = await this.oauthService.getWorkspaceStatus(organizationId);
    return { isConnected: status.isConnected };
  }

  @Post('webhook/update-scope')
  async updateWebhookScope(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Body() body: { organizationId: string; teamId: string },
  ): Promise<{ success: boolean }> {
    this.validateInternalKey(internalKey);
    if (!body.organizationId || !body.teamId) {
      throw new HttpException('organizationId and teamId required', HttpStatus.BAD_REQUEST);
    }

    await this.oauthService.updateWebhookScope(body.organizationId, body.teamId);
    return { success: true };
  }

  private validateInternalKey(internalKey: string | undefined): void {
    const expectedKey = this.configService.get('INTERNAL_SERVICE_KEY');
    if (!expectedKey || internalKey !== expectedKey) {
      throw new HttpException('Unauthorized', HttpStatus.UNAUTHORIZED);
    }
  }
}
