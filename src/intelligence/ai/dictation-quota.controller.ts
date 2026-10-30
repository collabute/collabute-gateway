import { Controller, Get, Header, Post } from '@nestjs/common';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import type { RequestUser } from '@/identity/session/types';
import { DictationQuotaService } from './dictation-quota.service';

@Controller('api/ai/dictation-quota')
export class DictationQuotaController {
  constructor(private readonly quota: DictationQuotaService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  allowance(@CurrentUser() user: RequestUser) {
    return this.quota.allowance(user);
  }

  /** Kept for desktop builds that still report each take; words are no longer counted. */
  @Post('record')
  @Header('Cache-Control', 'no-store')
  record(@CurrentUser() user: RequestUser) {
    return this.quota.allowance(user);
  }
}
