import { Body, Controller, Header, Post, BadRequestException } from '@nestjs/common';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import type { RequestUser } from '@/identity/session/types';
import { DictationRouteService } from './dictation-route.service';

@Controller('api/ai/dictation-route')
export class DictationRouteController {
  constructor(private readonly dictationRoute: DictationRouteService) {}

  @Post()
  @Header('Cache-Control', 'no-store')
  route(@CurrentUser() user: RequestUser, @Body() body: unknown) {
    const transcript = readTranscript(body);
    if (!transcript) {
      throw new BadRequestException('transcript is required');
    }
    return this.dictationRoute.route(user, transcript);
  }
}

function readTranscript(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null;
  const transcript = (body as { transcript?: unknown }).transcript;
  if (typeof transcript !== 'string') return null;
  const text = transcript.trim();
  return text.length > 0 ? text : null;
}
