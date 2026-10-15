import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { PlatformAdminGuard } from '@/product/platform-admin/platform-admin.guard';
import { AffiliatesService } from './affiliates.service';
import {
  createAffiliateSchema,
  payoutDecisionSchema,
  updateAffiliateSchema,
} from './affiliates.types';

@Controller('api/platform-admin/affiliates')
@UseGuards(PlatformAdminGuard)
export class AffiliatesAdminController {
  constructor(private readonly affiliatesService: AffiliatesService) {}

  @Get()
  overview() {
    return this.affiliatesService.adminOverview();
  }

  @Post()
  create(@Body() body: unknown) {
    const parsed = createAffiliateSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException('Add a name, a valid email, a 1-100% rate, and a length in months.');
    }
    return this.affiliatesService.createAffiliate(parsed.data);
  }

  @Patch(':id')
  async update(@Param('id') id: string, @Body() body: unknown) {
    const parsed = updateAffiliateSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException('Check the rate (1-100%) and length (1-120 months).');
    }
    await this.affiliatesService.updateAffiliate(id, parsed.data);
    return { ok: true };
  }

  @Post('payouts/:payoutId/decision')
  @HttpCode(HttpStatus.OK)
  decidePayout(@Param('payoutId') payoutId: string, @Body() body: unknown) {
    const parsed = payoutDecisionSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException('Choose stripe, manual, or reject.');
    }
    return this.affiliatesService.decidePayout(payoutId, parsed.data);
  }
}
