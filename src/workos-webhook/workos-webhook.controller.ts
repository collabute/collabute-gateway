import {
  BadRequestException,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { Public } from '@/common/decorators/public.decorator';
import { WorkosWebhookService } from './workos-webhook.service';

interface RawBodyRequest extends Request {
  rawBody?: Buffer;
}

@Controller('api/webhooks/workos')
export class WorkosWebhookController {
  constructor(private readonly workosWebhookService: WorkosWebhookService) {}

  @Post()
  @Public()
  @HttpCode(HttpStatus.OK)
  async handleWebhook(
    @Req() request: RawBodyRequest,
    @Headers('workos-signature') signatureHeader?: string,
  ): Promise<{ received: true }> {
    const payload = request.rawBody?.toString('utf8');
    if (!payload) {
      throw new BadRequestException('Missing raw webhook body');
    }

    await this.workosWebhookService.handleWebhook(payload, signatureHeader);

    return { received: true };
  }
}
