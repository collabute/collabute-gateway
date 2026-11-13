import { Controller, Logger, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import { RedisService } from '@/core/redis/redis.service';
import { EntitlementService } from '@/commerce/billing/entitlement.service';
import type { RequestUser } from '@/identity/session/types';
import { VoiceTokenService } from './voice-token.service';
import { issueVoiceToken } from './voice-token-issuer';

@Controller('api/ai/voice-token')
export class VoiceTokenController {
  private readonly logger = new Logger(VoiceTokenController.name);

  constructor(
    private readonly entitlementService: EntitlementService,
    private readonly redis: RedisService,
    private readonly voiceTokenService: VoiceTokenService,
  ) {}

  private get deps() {
    return {
      entitlementService: this.entitlementService,
      redis: this.redis,
      voiceTokenService: this.voiceTokenService,
      logger: this.logger,
    };
  }

  // No ORG_VIEW: on personal plans a signed-in user without a workspace may
  // dictate (the issuer still requires a workspace on the old billing model).
  @Post()
  create(@CurrentUser() user: RequestUser, @Res({ passthrough: true }) response: Response) {
    return issueVoiceToken(this.deps, {
      userId: user.id,
      organizationId: user.activeOrganizationId,
      setHeader: (name, value) => response.setHeader(name, value),
    });
  }
}
