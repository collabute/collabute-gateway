import {
  Controller,
  Post,
  Delete,
  Body,
  Param,
  BadRequestException,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import type { RequestUser } from '@/identity/session/types';
import { PushTokensService } from './push-tokens.service';
import { registerPushTokenSchema } from './push-tokens.types';

/**
 * Device-push registration for native mobile clients.
 *
 * - `POST /api/users/me/push-tokens` — upsert a (user, token) pair.
 * - `DELETE /api/users/me/push-tokens/:token` — remove a token, e.g. on
 *   sign-out or when Apple Push rejects it as invalid.
 *
 * Server-side notification delivery (APNs/FCM producers) is a follow-up; this
 * endpoint lets the iOS client ship today so tokens accumulate before the
 * pipeline lands.
 */
@Controller('api/users/me/push-tokens')
export class PushTokensController {
  constructor(private readonly service: PushTokensService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  async register(@CurrentUser() user: RequestUser, @Body() body: unknown) {
    const parsed = registerPushTokenSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    await this.service.upsert({
      userId: user.id,
      token: parsed.data.token,
      platform: parsed.data.platform,
      bundleId: parsed.data.bundleId,
      appVersion: parsed.data.appVersion,
    });
    return { success: true };
  }

  @Delete(':token')
  @HttpCode(HttpStatus.OK)
  async unregister(@CurrentUser() user: RequestUser, @Param('token') token: string) {
    if (!token || token.length < 10) {
      throw new BadRequestException('Invalid token');
    }
    await this.service.delete({ userId: user.id, token });
    return { success: true };
  }
}
