import {
  Controller,
  ForbiddenException,
  HttpCode,
  Logger,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { Public } from '@/core/common/decorators/public.decorator';
import { RedisService } from '@/core/redis/redis.service';
import { EntitlementService } from '@/commerce/billing/entitlement.service';
import { VoiceTokenService } from '@/edge/gateway/voice-token.service';
import { issueVoiceToken } from '@/edge/gateway/voice-token-issuer';
import { McpAuthGuard } from './mcp-auth.guard';
import type { McpAuthContext } from './mcp.types';

export const VOICE_TRANSCRIBE_SCOPE = 'voice:transcribe';

type McpRequest = Request & { mcpAuth?: McpAuthContext };

/**
 * Speech-to-text for apps signed in through Collabute's MCP OAuth (or an
 * agent API key) rather than a desktop session: e.g. a third-party Mac app's
 * dictation button. Same entitlement, limits and token as
 * `/api/ai/voice-token`, and only for a token granted `voice:transcribe`,
 * which is never part of a default grant.
 */
@Controller('api/mcp/voice-token')
export class McpVoiceTokenController {
  private readonly logger = new Logger(McpVoiceTokenController.name);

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
  @Public()
  @HttpCode(200)
  @UseGuards(McpAuthGuard)
  create(@Req() request: McpRequest, @Res({ passthrough: true }) response: Response) {
    const auth = request.mcpAuth;
    if (!auth) throw new UnauthorizedException('Missing bearer token');
    if (!auth.scopes.includes(VOICE_TRANSCRIBE_SCOPE)) {
      throw new ForbiddenException({
        code: 'MISSING_SCOPE',
        requiredScope: VOICE_TRANSCRIBE_SCOPE,
        message: `Sign in again and allow ${VOICE_TRANSCRIBE_SCOPE}.`,
      });
    }

    return issueVoiceToken(this.deps, {
      userId: auth.userId,
      organizationId: auth.organizationId,
      setHeader: (name, value) => response.setHeader(name, value),
    });
  }
}
