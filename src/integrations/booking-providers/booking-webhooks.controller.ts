import { Controller, Headers, HttpCode, HttpStatus, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { Public } from '@/core/common/decorators/public.decorator';
import { BookingWebhooksService } from './booking-webhooks.service';

interface RawBodyRequest extends Request {
  rawBody?: Buffer;
}

@Controller('api/booking-webhooks')
export class BookingWebhooksController {
  constructor(private readonly webhooks: BookingWebhooksService) {}

  @Post('calendly')
  @Public()
  @HttpCode(HttpStatus.OK)
  async calendly(
    @Req() request: RawBodyRequest,
    @Query('connection') connectionId: string | undefined,
    @Headers('calendly-webhook-signature') signature: string | undefined,
  ): Promise<{ received: true }> {
    return this.webhooks.handle({
      provider: 'calendly',
      connectionId,
      rawBody: request.rawBody,
      signatureHeader: signature,
    });
  }

  @Post('calcom')
  @Public()
  @HttpCode(HttpStatus.OK)
  async calcom(
    @Req() request: RawBodyRequest,
    @Query('connection') connectionId: string | undefined,
    @Headers('x-cal-signature-256') signature: string | undefined,
  ): Promise<{ received: true }> {
    return this.webhooks.handle({
      provider: 'calcom',
      connectionId,
      rawBody: request.rawBody,
      signatureHeader: signature,
    });
  }
}
