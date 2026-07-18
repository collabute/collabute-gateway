import { Controller, Get, Headers, UnauthorizedException } from '@nestjs/common';
import { Public } from '@/core/common/decorators/public.decorator';
import { ConfigService } from '@/core/config/config.service';
import { NotionOauthService } from './notion-oauth.service';
import type { NotionInternalStatus } from './notion.types';

/**
 * Internal Notion status for the AI services' tool bridges.
 * Notion connections are per-USER (unlike the org-scoped PostHog variant),
 * so this endpoint is scoped by x-user-id.
 */
@Controller('internal/notion')
@Public()
export class InternalNotionController {
  constructor(
    private readonly config: ConfigService,
    private readonly notionOauth: NotionOauthService,
  ) {}

  @Get('status')
  async status(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Headers('x-user-id') userId: string | undefined,
  ): Promise<NotionInternalStatus> {
    this.assertInternal(internalKey);
    if (!userId) {
      throw new UnauthorizedException('Missing user id');
    }

    const status = await this.notionOauth.getStatus(userId);
    return status.connected
      ? { status: 'connected', workspaceName: status.workspaceName }
      : { status: 'not_connected' };
  }

  private assertInternal(internalKey: string | undefined): void {
    const expected = this.config.get('INTERNAL_SERVICE_KEY');
    if (!expected || internalKey !== expected) {
      throw new UnauthorizedException('Invalid internal service key');
    }
  }
}
