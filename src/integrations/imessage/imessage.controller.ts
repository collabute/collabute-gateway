import { BadRequestException, Body, Controller, Get, Patch, Post } from '@nestjs/common';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import { RequirePremiumIntegration } from '@/edge/gateway/integration-access';
import { IntegrationType, Permission } from '@/identity/permissions/permissions.constants';
import { RequirePermissions } from '@/identity/permissions/permissions.guard';
import type { RequestUser } from '@/identity/session/types';
import { ImessageService } from './imessage.service';
import {
  UpdateImessageSettingsSchema,
  type ImessageSetupCodeResult,
  type ImessageStatus,
  type ImessageUserContext,
  type UpdateImessageSettingsInput,
} from './imessage.types';

/**
 * iMessage agent settings for the signed-in user (desktop Settings).
 *
 * iMessage is a personal per-user feature: every route operates solely on the
 * requesting user's own connection, so all routes require only the
 * member-level integration:view permission — never the org-admin
 * connect/configure/disconnect permissions. The premium-plan and
 * canUseIntegration('imessage') gate is the one the proxy applied when these
 * routes were forwarded to the communication service.
 */
@Controller('api/imessage')
@RequirePremiumIntegration(IntegrationType.IMESSAGE, 'iMessage')
export class ImessageController {
  constructor(private readonly imessageService: ImessageService) {}

  @Get('status')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async getStatus(@CurrentUser() user: RequestUser): Promise<ImessageStatus> {
    return this.imessageService.getStatusForUser(this.toContext(user));
  }

  @Post('setup-code')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async createSetupCode(@CurrentUser() user: RequestUser): Promise<ImessageSetupCodeResult> {
    return this.imessageService.createSetupCode(this.toContext(user));
  }

  @Patch('settings')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async updateSettings(
    @CurrentUser() user: RequestUser,
    @Body() body: UpdateImessageSettingsInput,
  ): Promise<ImessageStatus> {
    const validated = UpdateImessageSettingsSchema.parse(body);
    if (Object.keys(validated).length === 0) {
      throw new BadRequestException('At least one setting is required');
    }

    return this.imessageService.updateSettings(this.toContext(user), validated);
  }

  @Post('disable')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async disable(@CurrentUser() user: RequestUser): Promise<ImessageStatus> {
    return this.imessageService.disableForUser(this.toContext(user));
  }

  private toContext(user: RequestUser): ImessageUserContext {
    return { organizationId: user.activeOrganizationId, userId: user.id };
  }
}
