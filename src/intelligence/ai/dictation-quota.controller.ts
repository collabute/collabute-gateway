import { Controller, Get, Header, Post } from '@nestjs/common';
import { DictationQuotaService } from './dictation-quota.service';

/** Signed-in only (global auth guard). Flow dictation is unlimited, so this always allows. */
@Controller('api/ai/dictation-quota')
export class DictationQuotaController {
  constructor(private readonly quota: DictationQuotaService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  allowance() {
    return this.quota.allowance();
  }

  /** Kept for desktop builds that still report each take; words are no longer counted. */
  @Post('record')
  @Header('Cache-Control', 'no-store')
  record() {
    return this.quota.allowance();
  }
}
