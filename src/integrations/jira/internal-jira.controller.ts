import { Body, Controller, Get, Headers, HttpException, HttpStatus, Post } from '@nestjs/common';
import { Public } from '@/core/common/decorators/public.decorator';
import { ConfigService } from '@/core/config/config.service';
import { JiraOAuthService } from './jira-oauth.service';

/**
 * Internal Jira endpoints for service-to-service calls.
 * Task service calls this to update webhook scope when default project changes.
 */
@Controller('internal/jira')
@Public()
export class InternalJiraController {
  constructor(
    private readonly configService: ConfigService,
    private readonly oauthService: JiraOAuthService,
  ) {}

  @Get('status')
  async getStatus(
    @Headers('x-organization-id') organizationId: string | undefined,
    @Headers('x-internal-key') internalKey: string | undefined,
  ): Promise<{ isConnected: boolean }> {
    const expectedKey = this.configService.get('INTERNAL_SERVICE_KEY');
    if (!expectedKey || internalKey !== expectedKey) {
      throw new HttpException('Unauthorized', HttpStatus.UNAUTHORIZED);
    }
    if (!organizationId) {
      throw new HttpException('Organization ID required', HttpStatus.BAD_REQUEST);
    }

    const status = await this.oauthService.getWorkspaceStatus(organizationId);
    return { isConnected: status.isConnected };
  }

  @Post('webhook/update-scope')
  async updateWebhookScope(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Body() body: { organizationId: string; projectKey: string },
  ): Promise<{ success: boolean }> {
    const expectedKey = this.configService.get('INTERNAL_SERVICE_KEY');
    if (!expectedKey || internalKey !== expectedKey) {
      throw new HttpException('Unauthorized', HttpStatus.UNAUTHORIZED);
    }
    if (!body.organizationId || !body.projectKey) {
      throw new HttpException('organizationId and projectKey required', HttpStatus.BAD_REQUEST);
    }

    await this.oauthService.updateWebhookScope(body.organizationId, body.projectKey);
    return { success: true };
  }
}
