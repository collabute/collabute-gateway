import { Controller, Logger, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import { RedisService } from '@/core/redis/redis.service';
import { EntitlementService } from '@/commerce/billing/entitlement.service';
import type { RequestUser } from '@/identity/session/types';
import { Permission } from '@/identity/permissions/permissions.constants';
import { RequirePermissions } from '@/identity/permissions/permissions.guard';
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

  @Post()
  @RequirePermissions(Permission.ORG_VIEW)
  create(@CurrentUser() user: RequestUser, @Res({ passthrough: true }) response: Response) {
    return issueVoiceToken(this.deps, {
      userId: user.id,
      organizationId: user.activeOrganizationId,
      setHeader: (name, value) => response.setHeader(name, value),
    });
  }
}
