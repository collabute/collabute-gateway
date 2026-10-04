import { BadRequestException, Body, Controller, Get, Header, Post } from '@nestjs/common';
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

  @Post('record')
  @Header('Cache-Control', 'no-store')
  record(@CurrentUser() user: RequestUser, @Body() body: unknown) {
    const transcript = readTranscript(body);
    if (!transcript) throw new BadRequestException('transcript is required');
    return this.quota.record(user, transcript);
  }
}

function readTranscript(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null;
  const transcript = (body as { transcript?: unknown }).transcript;
  if (typeof transcript !== 'string') return null;
  const text = transcript.trim();
  return text.length > 0 ? text : null;
}
