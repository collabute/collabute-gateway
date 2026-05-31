import { Body, Controller, Headers, Post, UnauthorizedException } from '@nestjs/common';
import { Public } from '@/core/common/decorators/public.decorator';
import { ConfigService } from '@/core/config/config.service';
import { McpOAuthService } from './mcp-oauth.service';

@Controller('internal/mcp')
@Public()
export class InternalMcpController {
  constructor(
    private readonly config: ConfigService,
    private readonly oauth: McpOAuthService,
  ) {}

  @Post('token')
  async token(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Body()
    body: {
      userId?: string;
      organizationId?: string;
      scopes?: string[];
      clientId?: string;
      clientName?: string;
    },
  ) {
    this.assertInternal(internalKey);
    if (!body.userId || !body.organizationId) {
      throw new UnauthorizedException('Missing internal token subject');
    }
    return this.oauth.issueInternalAccessToken({
      userId: body.userId,
      organizationId: body.organizationId,
      scopes: body.scopes ?? [],
      clientId: body.clientId,
      clientName: body.clientName,
    });
  }

  private assertInternal(internalKey: string | undefined): void {
    const expected = this.config.get('INTERNAL_SERVICE_KEY');
    if (!expected || internalKey !== expected) {
      throw new UnauthorizedException('Invalid internal service key');
    }
  }
}
