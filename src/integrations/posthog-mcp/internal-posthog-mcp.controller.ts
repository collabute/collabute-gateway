import { Controller, Get, Headers, UnauthorizedException } from '@nestjs/common';
import { Public } from '@/core/common/decorators/public.decorator';
import { ConfigService } from '@/core/config/config.service';
import { PosthogMcpOAuthService } from './posthog-mcp-oauth.service';
import type { PosthogMcpStatus } from './posthog-mcp.types';

@Controller('internal/posthog')
@Public()
export class InternalPosthogMcpController {
  constructor(
    private readonly config: ConfigService,
    private readonly posthog: PosthogMcpOAuthService,
  ) {}

  @Get('status')
  async status(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Headers('x-organization-id') organizationId: string | undefined,
  ): Promise<PosthogMcpStatus> {
    this.assertInternal(internalKey);
    if (!organizationId) {
      throw new UnauthorizedException('Missing organization id');
    }
    return this.posthog.getStatus(organizationId);
  }

  private assertInternal(internalKey: string | undefined): void {
    const expected = this.config.get('INTERNAL_SERVICE_KEY');
    if (!expected || internalKey !== expected) {
      throw new UnauthorizedException('Invalid internal service key');
    }
  }
}
