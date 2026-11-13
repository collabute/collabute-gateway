import { Controller, Get, NotFoundException, Param, UseGuards } from '@nestjs/common';
import { PlatformAdminGuard } from '@/product/platform-admin/platform-admin.guard';
import { AppSumoLicensingService } from './appsumo-licensing.service';

/** Support lookup: a license, the Collabute account it is linked to, and its webhook history. */
@Controller('api/platform-admin/appsumo')
@UseGuards(PlatformAdminGuard)
export class AppSumoAdminController {
  constructor(private readonly licensing: AppSumoLicensingService) {}

  @Get('licenses/:licenseKey')
  async lookup(@Param('licenseKey') licenseKey: string) {
    const found = await this.licensing.lookup(licenseKey.trim());
    if (!found) throw new NotFoundException('No AppSumo license with that key.');
    return found;
  }
}
