import {
  BadRequestException,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Logger,
  Post,
  Req,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { Public } from '@/core/common/decorators/public.decorator';
import { ConfigService } from '@/core/config/config.service';
import { AppSumoLicensingService } from './appsumo-licensing.service';
import { verifyAppSumoSignature } from './appsumo-signature';
import { appsumoWebhookSchema } from './appsumo.types';

interface RawBodyRequest extends Request {
  rawBody?: Buffer;
}

/** Signed requests older or newer than this are refused, so a captured request can't be replayed. */
const MAX_TIMESTAMP_SKEW_MS = 5 * 60 * 1000;

@Controller('api/webhooks/appsumo')
export class AppSumoWebhookController {
  private readonly logger = new Logger(AppSumoWebhookController.name);

  constructor(
    private readonly configService: ConfigService,
    private readonly licensing: AppSumoLicensingService,
  ) {}

  @Post()
  @Public()
  @HttpCode(HttpStatus.OK)
  async handleWebhook(
    @Req() request: RawBodyRequest,
    @Headers('x-appsumo-signature') signature?: string,
    @Headers('x-appsumo-timestamp') timestamp?: string,
  ): Promise<{ success: true; event: string }> {
    const privateKey = this.configService.get('APPSUMO_PRIVATE_KEY');
    if (!privateKey) {
      throw new ServiceUnavailableException({
        success: false,
        message: 'AppSumo licensing is not configured',
      });
    }

    const rawBody = request.rawBody;
    if (!rawBody) {
      throw new BadRequestException({ success: false, message: 'Missing webhook body' });
    }
    if (!verifyAppSumoSignature({ privateKey, timestamp, signature, rawBody })) {
      this.logger.warn('Rejected AppSumo webhook with a missing or invalid signature');
      throw new UnauthorizedException({ success: false, message: 'Invalid signature' });
    }

    const sentAt = Number(timestamp);
    if (!Number.isFinite(sentAt) || Math.abs(Date.now() - sentAt) > MAX_TIMESTAMP_SKEW_MS) {
      this.logger.warn(
        `Rejected AppSumo webhook with timestamp ${timestamp}, more than 5 minutes from now`,
      );
      throw new UnauthorizedException({ success: false, message: 'Stale timestamp' });
    }

    const parsed = appsumoWebhookSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new BadRequestException({ success: false, message: 'Invalid AppSumo webhook payload' });
    }

    const payload = parsed.data;
    await this.licensing.handleWebhook(payload);
    this.logger.log(
      `AppSumo ${payload.event}${payload.test ? ' (test)' : ''} handled for license ${payload.license_key.slice(0, 8)}…`,
    );
    return { success: true, event: payload.event };
  }
}
