import { Controller, Get, Headers, HttpException, HttpStatus } from '@nestjs/common';
import { timingSafeEqual } from 'crypto';
import { Public } from '@/core/common/decorators/public.decorator';
import { ConfigService } from '@/core/config/config.service';
import { GithubAppService } from './github-app.service';
import type { GithubConnectionStatus } from './github.types';

@Controller('internal/github')
@Public()
export class InternalGithubController {
  constructor(
    private readonly configService: ConfigService,
    private readonly githubApp: GithubAppService,
  ) {}

  @Get('status')
  async status(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Headers('x-organization-id') organizationId: string | undefined,
  ): Promise<GithubConnectionStatus> {
    this.validateInternalKey(internalKey);
    if (!organizationId) {
      throw new HttpException('Organization ID required', HttpStatus.BAD_REQUEST);
    }
    return this.githubApp.getStatus(organizationId);
  }

  private validateInternalKey(internalKey: string | undefined): void {
    const expected = this.configService.get('INTERNAL_SERVICE_KEY');
    if (!expected || !internalKey) {
      throw new HttpException('Unauthorized', HttpStatus.UNAUTHORIZED);
    }
    const expectedBuffer = Buffer.from(expected);
    const actualBuffer = Buffer.from(internalKey);
    if (
      expectedBuffer.length !== actualBuffer.length ||
      !timingSafeEqual(expectedBuffer, actualBuffer)
    ) {
      throw new HttpException('Unauthorized', HttpStatus.UNAUTHORIZED);
    }
  }
}
