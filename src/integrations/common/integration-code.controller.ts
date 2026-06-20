import { Controller, Post, Body, Req, HttpStatus, HttpException } from '@nestjs/common';
import type { Request } from 'express';
import type { RequestUser } from '@/identity/session/types';
import { IntegrationCodeService, type IntegrationProvider } from './integration-code.service';
import { ConfigService } from '@/core/config/config.service';

interface GenerateCodeRequest {
  provider: IntegrationProvider;
}

interface GenerateCodeResponse {
  code: string;
  expiresIn: number;
  connectUrl: string;
}

@Controller('api/auth')
export class IntegrationCodeController {
  constructor(
    private readonly integrationCodeService: IntegrationCodeService,
    private readonly configService: ConfigService,
  ) {}

  /**
   * POST /api/auth/integration-code
   * Generates a one-time code for initiating OAuth flow from desktop app
   */
  @Post('integration-code')
  async generateIntegrationCode(
    @Req() request: Request,
    @Body() body: GenerateCodeRequest,
  ): Promise<GenerateCodeResponse> {
    const user = request.user as RequestUser | undefined;
    if (!user?.id) {
      throw new HttpException('Unauthorized', HttpStatus.UNAUTHORIZED);
    }

    // Note: 'google-calendar' removed - now handled by WorkOS Pipes
    const validProviders: IntegrationProvider[] = ['slack', 'linear', 'zoom', 'outlook', 'notion'];

    if (!validProviders.includes(body.provider)) {
      throw new HttpException('Invalid provider', HttpStatus.BAD_REQUEST);
    }

    const code = await this.integrationCodeService.generateCode(user.id, body.provider);
    const appUrl = this.configService.get('APP_URL') ?? 'http://localhost:8080';

    // Build the connect URL based on provider
    const connectUrl = `${appUrl}/api/integrations/${body.provider}/connect?code=${code}`;

    return {
      code,
      expiresIn: 60, // seconds
      connectUrl,
    };
  }
}
