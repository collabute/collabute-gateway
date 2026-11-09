import { BadRequestException, Body, Controller, Get, Header, Post } from '@nestjs/common';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import type { RequestUser } from '@/identity/session/types';
import { recordFlowWordsSchema } from './flow-activation';
import { FlowActivationService } from './flow-activation.service';

/** Signed-in only (global auth guard). The desktop reports each Flow take's word count. */
@Controller('api/flow')
export class FlowController {
  constructor(private readonly flowActivation: FlowActivationService) {}

  @Get('progress')
  @Header('Cache-Control', 'no-store')
  progress(@CurrentUser() user: RequestUser) {
    return this.flowActivation.getProgress(user.id);
  }

  @Post('words')
  @Header('Cache-Control', 'no-store')
  record(@CurrentUser() user: RequestUser, @Body() body: unknown) {
    const parsed = recordFlowWordsSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues);
    }
    return this.flowActivation.recordWords(user.id, parsed.data);
  }
}
