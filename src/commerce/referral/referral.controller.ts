import {
  Controller,
  Get,
  Post,
  Body,
  Query,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import type { RequestUser } from '@/identity/session/types';
import { ReferralService } from './referral.service';
import { markGiftSeenSchema, trackReferralSchema, type TrackReferralDto } from './referral.types';

@Controller('api/referral')
export class ReferralController {
  constructor(private readonly referralService: ReferralService) {}

  // ─── Referral Info ────────────────────────────────────────────────────

  @Get('info')
  async getReferralInfo(@CurrentUser() user: RequestUser) {
    const organizationId = this.requireOrganization(user);
    return this.referralService.getReferralInfo(user.id, organizationId);
  }

  // ─── Referral History ─────────────────────────────────────────────────

  @Get('history')
  async getReferralHistory(
    @CurrentUser() user: RequestUser,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    return this.referralService.getReferralHistory(
      user.id,
      limit ? parseInt(limit, 10) : undefined,
      offset ? parseInt(offset, 10) : undefined,
    );
  }

  // ─── Track Referral ───────────────────────────────────────────────────

  @Post('track')
  async trackReferralSignup(@CurrentUser() user: RequestUser, @Body() body: TrackReferralDto) {
    const parsed = trackReferralSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues);
    }

    return this.referralService.trackReferralSignup(parsed.data.referralCode, user.id);
  }

  // ─── Gift (a free month of Pro at 2,000 words) ────────────────────────

  @Get('gift')
  async getGift(@CurrentUser() user: RequestUser) {
    return this.referralService.getGift(user.id);
  }

  @Post('gift/seen')
  async markGiftSeen(@CurrentUser() user: RequestUser, @Body() body: unknown) {
    const parsed = markGiftSeenSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues);
    }
    return this.referralService.markGiftSeen(user.id, parsed.data.id);
  }

  // ─── Credit Balance ───────────────────────────────────────────────────

  @Get('credits/balance')
  async getCreditBalance(@CurrentUser() user: RequestUser) {
    const organizationId = this.requireOrganization(user);
    return this.referralService.getCreditBalance(organizationId);
  }

  // ─── Credit Transactions ──────────────────────────────────────────────

  @Get('credits/transactions')
  async getCreditTransactions(
    @CurrentUser() user: RequestUser,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    const organizationId = this.requireOrganization(user);
    return this.referralService.getCreditTransactions(
      organizationId,
      limit ? parseInt(limit, 10) : undefined,
      offset ? parseInt(offset, 10) : undefined,
    );
  }

  // ─── Helpers ──────────────────────────────────────────────────────────

  private requireOrganization(user: RequestUser): string {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new ForbiddenException('Organization membership required');
    }
    return organizationId;
  }
}
