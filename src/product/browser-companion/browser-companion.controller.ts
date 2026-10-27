import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  UnauthorizedException,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import { Public } from '@/core/common/decorators/public.decorator';
import type { RequestUser } from '@/identity/session/types';
import { BrowserCompanionService } from './browser-companion.service';
import {
  browserCompanionCaptureSchema,
  browserCompanionSpeakerObservationsSchema,
  exchangeBrowserCompanionPairingSchema,
  parseBrowserCompanionCredential,
} from './browser-companion.types';

@Controller('api/browser-companion')
export class BrowserCompanionController {
  constructor(private readonly companion: BrowserCompanionService) {}

  @Get()
  getStatus(@CurrentUser() user: RequestUser) {
    return this.companion.getStatus(user);
  }

  @Post('pairings')
  @HttpCode(HttpStatus.CREATED)
  createPairing(@CurrentUser() user: RequestUser) {
    return this.companion.createPairing(user);
  }

  @Post('pairings/exchange')
  @Public()
  exchange(@Body() body: unknown) {
    const parsed = exchangeBrowserCompanionPairingSchema.safeParse(body);
    if (!parsed.success) throw new UnauthorizedException('Browser companion pairing is invalid.');
    return this.companion.exchangePairing(parsed.data);
  }

  /** Flow in Chrome: a pairing code for the desktop app to hand to the extension. */
  @Post('agent/pairings')
  @Throttle({ short: { limit: 10, ttl: 60_000 } })
  @HttpCode(HttpStatus.CREATED)
  createAgentPairing(@CurrentUser() user: RequestUser, @Body() body: unknown) {
    const nonce =
      body && typeof body === 'object' && typeof (body as { nonce?: unknown }).nonce === 'string'
        ? (body as { nonce: string }).nonce
        : undefined;
    return this.companion.createAgentPairing(user, nonce);
  }

  /** Flow in Chrome: the extension collects the pairing code made for its nonce. */
  @Post('agent/pairings/claim')
  @Public()
  @Throttle({ short: { limit: 60, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  async claimAgentPairing(@Body() body: unknown) {
    const nonce =
      body && typeof body === 'object' && typeof (body as { nonce?: unknown }).nonce === 'string'
        ? (body as { nonce: string }).nonce
        : '';
    const claimed = await this.companion.claimAgentPairing(nonce);
    if (!claimed) throw new NotFoundException('No pairing code yet.');
    return claimed;
  }

  /** Flow in Chrome: a one-time ticket to open the agent socket. */
  @Post('agent/socket-ticket')
  @Public()
  @Throttle({ short: { limit: 30, ttl: 60_000 } })
  @HttpCode(HttpStatus.CREATED)
  agentSocketTicket(@Headers('authorization') authorization: string | undefined) {
    const credential = parseBrowserCompanionCredential(authorization);
    if (!credential) throw new UnauthorizedException('Browser companion authentication failed.');
    return this.companion.createAgentSocketTicket(credential);
  }

  @Post('capture')
  @Public()
  @HttpCode(HttpStatus.ACCEPTED)
  capture(@Headers('authorization') authorization: string | undefined, @Body() body: unknown) {
    const credential = parseBrowserCompanionCredential(authorization);
    const parsed = browserCompanionCaptureSchema.safeParse(body);
    if (!credential || !parsed.success) {
      throw new UnauthorizedException('Browser companion capture request is invalid.');
    }
    return this.companion.capture(credential, parsed.data);
  }

  @Post('speaker-observations')
  @Public()
  @HttpCode(HttpStatus.ACCEPTED)
  @Throttle({ short: { limit: 30, ttl: 60_000 } })
  speakerObservations(
    @Headers('authorization') authorization: string | undefined,
    @Body() body: unknown,
  ) {
    const credential = parseBrowserCompanionCredential(authorization);
    if (!credential) {
      throw new UnauthorizedException('Browser companion authentication is invalid.');
    }
    const parsed = browserCompanionSpeakerObservationsSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException('Browser companion speaker observations are invalid.');
    }
    return this.companion.speakerObservations(credential, parsed.data);
  }

  @Delete('installations/:installationId')
  @HttpCode(HttpStatus.NO_CONTENT)
  revoke(@CurrentUser() user: RequestUser, @Param('installationId') installationId: string) {
    return this.companion.revoke(user, installationId);
  }
}
