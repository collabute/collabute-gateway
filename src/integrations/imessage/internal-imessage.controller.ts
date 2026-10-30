import { timingSafeEqual } from 'node:crypto';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpException,
  HttpStatus,
  Post,
  Query,
} from '@nestjs/common';
import { Public } from '@/core/common/decorators/public.decorator';
import { ConfigService } from '@/core/config/config.service';
import { ImessageService } from './imessage.service';
import type {
  ImessageDirectMessageReason,
  ImessageDirectMessageResult,
  ImessageOrganizationStatus,
  ImessageStatus,
} from './imessage.types';

/**
 * Internal iMessage endpoints for service-to-service calls (meeting-service
 * sends prep notes, follow-ups and schedule results through `dm`). Paths and
 * response shapes match the communication service's, so callers only change
 * their base URL.
 */
@Controller('internal/imessage')
@Public()
export class InternalImessageController {
  constructor(
    private readonly configService: ConfigService,
    private readonly imessageService: ImessageService,
  ) {}

  @Get('status')
  async getStatus(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Headers('x-internal-service-key') internalServiceKey: string | undefined,
    @Headers('x-organization-id') organizationId: string | undefined,
    @Query('userId') userId?: string,
  ): Promise<ImessageStatus | ImessageOrganizationStatus> {
    this.validateInternalKey(internalKey ?? internalServiceKey);
    if (!organizationId) {
      throw new BadRequestException('x-organization-id header is required');
    }

    return this.imessageService.getInternalStatus(organizationId, userId);
  }

  @Post('dm')
  async sendDirectMessage(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Headers('x-internal-service-key') internalServiceKey: string | undefined,
    @Headers('x-organization-id') organizationId: string | undefined,
    @Body()
    body: {
      reason?: ImessageDirectMessageReason;
      text?: string;
      userId?: string;
    },
  ): Promise<ImessageDirectMessageResult> {
    this.validateInternalKey(internalKey ?? internalServiceKey);
    if (!organizationId) {
      throw new BadRequestException('x-organization-id header is required');
    }

    if (!body?.userId || typeof body.userId !== 'string') {
      throw new BadRequestException('userId is required');
    }

    if (!body.text || typeof body.text !== 'string' || body.text.trim().length === 0) {
      throw new BadRequestException('text is required');
    }

    return this.imessageService.sendDirectMessageToUser(
      organizationId,
      body.userId,
      body.text.trim(),
      body.reason ?? 'manual',
    );
  }

  /**
   * Gateway callers send `x-internal-key`. The communication service's callers
   * send `x-internal-service-key` with the same INTERNAL_SERVICE_KEY value; it
   * is accepted too so meeting-service can switch its base URL without a header
   * change. Drop it once every caller sends `x-internal-key`.
   */
  private validateInternalKey(providedKey: string | undefined): void {
    const expectedKey = this.configService.get('INTERNAL_SERVICE_KEY');
    if (!expectedKey || !providedKey) {
      throw new HttpException('Unauthorized', HttpStatus.UNAUTHORIZED);
    }

    const expected = Buffer.from(expectedKey);
    const provided = Buffer.from(providedKey);
    if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) {
      throw new HttpException('Unauthorized', HttpStatus.UNAUTHORIZED);
    }
  }
}
