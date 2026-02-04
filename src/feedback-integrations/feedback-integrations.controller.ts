import { Controller, Get, Post, Delete, Param, Query, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@/common/guards/auth.guard';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { FeedbackIntegrationsService } from './feedback-integrations.service';

interface UserContext {
  userId: string;
  organizationId: string;
}

class OAuthCallbackDto {
  code!: string;
  state!: string;
}

@Controller('api/feedback-integrations')
@UseGuards(AuthGuard)
export class FeedbackIntegrationsController {
  constructor(private readonly integrationsService: FeedbackIntegrationsService) {}

  @Get('providers')
  async getAvailableProviders() {
    return this.integrationsService.getAvailableProviders();
  }

  @Post(':provider/connect')
  async connectIntegration(@CurrentUser() user: UserContext, @Param('provider') provider: string) {
    return this.integrationsService.initiateOAuth(provider, {
      userId: user.userId,
      organizationId: user.organizationId,
    });
  }

  @Get('callback')
  async oauthCallback(@Query() query: OAuthCallbackDto) {
    return this.integrationsService.handleOAuthCallback({
      code: query.code,
      state: query.state,
    });
  }

  @Get()
  async listIntegrations(@CurrentUser() user: UserContext) {
    return this.integrationsService.listIntegrations(user.organizationId);
  }

  @Get(':id')
  async getIntegration(@CurrentUser() user: UserContext, @Param('id') id: string) {
    return this.integrationsService.getIntegration(id, user.organizationId);
  }

  @Delete(':id')
  async disconnectIntegration(@CurrentUser() user: UserContext, @Param('id') id: string) {
    await this.integrationsService.disconnect(id, user.organizationId);
    return { success: true };
  }

  @Post(':id/sync')
  async syncIntegration(@CurrentUser() user: UserContext, @Param('id') id: string) {
    return this.integrationsService.sync(id, user.organizationId);
  }
}
