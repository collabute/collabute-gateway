import { BadRequestException, Body, Controller, Get, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import { Public } from '@/core/common/decorators/public.decorator';
import type { RequestUser } from '@/identity/session/types';
import { AffiliatesService } from './affiliates.service';
import { payoutSetupSchema, recordClickSchema } from './affiliates.types';

@Controller('api/affiliates')
export class AffiliatesController {
  constructor(private readonly affiliatesService: AffiliatesService) {}

  /** Called by the landing server when someone opens collabute.ai/a/<code>. */
  @Post('click')
  @Public()
  @HttpCode(HttpStatus.OK)
  async recordClick(@Body() body: unknown) {
    const parsed = recordClickSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException('Missing link code.');
    }
    return { valid: await this.affiliatesService.recordClick(parsed.data.code) };
  }

  @Get('me')
  dashboard(@CurrentUser() user: RequestUser) {
    return this.affiliatesService.getDashboard(user);
  }

  @Post('me/payout-setup')
  @HttpCode(HttpStatus.OK)
  startPayoutSetup(@CurrentUser() user: RequestUser, @Body() body: unknown) {
    const parsed = payoutSetupSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException('Choose your country.');
    }
    return this.affiliatesService.startPayoutSetup(user, parsed.data.country);
  }

  @Post('me/stripe-dashboard')
  @HttpCode(HttpStatus.OK)
  stripeDashboard(@CurrentUser() user: RequestUser) {
    return this.affiliatesService.stripeDashboardLink(user);
  }

  @Post('me/withdrawals')
  @HttpCode(HttpStatus.OK)
  requestPayout(@CurrentUser() user: RequestUser) {
    return this.affiliatesService.requestPayout(user);
  }
}
