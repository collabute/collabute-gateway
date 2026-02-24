import {
  Body,
  Controller,
  Get,
  Headers,
  HttpException,
  HttpStatus,
  Post,
} from '@nestjs/common';
import { Public } from '@/common/decorators/public.decorator';
import { ConfigService } from '@/config/config.service';
import { VercelOAuthService } from './vercel-oauth.service';

interface AccessTokenRequestBody {
  organizationId?: string;
}

@Controller('internal/vercel')
@Public()
export class InternalVercelController {
  constructor(
    private readonly configService: ConfigService,
    private readonly oauthService: VercelOAuthService,
  ) {}

  @Get('status')
  async status(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Headers('x-organization-id') organizationId: string | undefined,
  ): Promise<{ isConnected: boolean; defaultTeamId?: string }> {
    this.validateInternalKey(internalKey);

    if (!organizationId) {
      throw new HttpException('Organization ID required', HttpStatus.BAD_REQUEST);
    }

    const status = await this.oauthService.getStatus(organizationId);
    return { isConnected: status.isConnected, defaultTeamId: status.defaultTeamId };
  }

  @Post('access-token')
  async accessToken(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Headers('x-organization-id') organizationIdHeader: string | undefined,
    @Body() body: AccessTokenRequestBody,
  ): Promise<{ accessToken: string | null; error?: 'not_connected' }> {
    this.validateInternalKey(internalKey);

    const organizationId = body.organizationId ?? organizationIdHeader;
    if (!organizationId) {
      throw new HttpException('Organization ID required', HttpStatus.BAD_REQUEST);
    }

    const accessToken = await this.oauthService.getAccessToken(organizationId);
    if (!accessToken) {
      return { accessToken: null, error: 'not_connected' };
    }

    return { accessToken };
  }

  @Get('connections')
  async listConnections(
    @Headers('x-internal-key') internalKey: string | undefined,
  ): Promise<{
    organizations: Array<{
      organizationId: string;
      installedBy: string | null;
      installedAt: Date | null;
      accountName?: string;
    }>;
  }> {
    this.validateInternalKey(internalKey);
    const organizations = await this.oauthService.listConnectedOrganizations();
    return { organizations };
  }

  private validateInternalKey(internalKey: string | undefined): void {
    const expected = this.configService.get('INTERNAL_SERVICE_KEY');
    if (!expected || !internalKey || internalKey !== expected) {
      throw new HttpException('Unauthorized', HttpStatus.UNAUTHORIZED);
    }
  }
}
