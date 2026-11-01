import { Body, Controller, Header, Post, BadRequestException } from '@nestjs/common';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import type { RequestUser } from '@/identity/session/types';
import { DictationRouteService } from './dictation-route.service';
import { readDictationRouteText } from './dictation-route';

@Controller('api/ai/dictation-route')
export class DictationRouteController {
  constructor(private readonly dictationRoute: DictationRouteService) {}

  @Post()
  @Header('Cache-Control', 'no-store')
  route(@CurrentUser() user: RequestUser, @Body() body: unknown) {
    const text = readDictationRouteText(body);
    if (!text) {
      throw new BadRequestException('transcript is required');
    }
    return this.dictationRoute.route(user, text);
  }
}
