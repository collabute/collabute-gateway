import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  GoneException,
  Get,
  HttpException,
  HttpStatus,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  Param,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import { Public } from '@/core/common/decorators/public.decorator';
import type { RequestUser } from '@/identity/session/types';
import type { McpConnectorProviderDefinition } from './mcp-connector-providers';
import { McpConnectorsService } from './mcp-connectors.service';
import {
  McpConnectorClaimError,
  McpConnectorConfigurationError,
  type McpConnectorReturnTarget,
  type McpConnectorStatus,
} from './mcp-connectors.types';

/**
 * Per-user remote MCP connectors. Served by the gateway itself: AppModule
 * registers this module ahead of GatewayModule's catch-all proxy, and nothing
 * under /api/mcp-connectors is in routes.json.
 */
@Controller('api/mcp-connectors')
export class McpConnectorsController {
  private readonly logger = new Logger(McpConnectorsController.name);

  constructor(private readonly connectors: McpConnectorsService) {}

  @Get()
  async list(@CurrentUser() user: RequestUser): Promise<{ connectors: McpConnectorStatus[] }> {
    return { connectors: await this.connectors.getStatuses(user.id) };
  }

  @Get(':provider/oauth/url')
  async oauthUrl(
    @CurrentUser() user: RequestUser,
    @Param('provider') providerId: string,
    @Query('returnTo') returnTo?: string,
  ): Promise<{ url: string }> {
    const provider = this.requireProvider(providerId);
    try {
      return {
        url: await this.connectors.getOAuthUrl(user.id, provider, {
          returnTo: this.parseReturnTo(returnTo),
        }),
      };
    } catch (error) {
      if (error instanceof McpConnectorConfigurationError) {
        throw new HttpException(error.message, HttpStatus.SERVICE_UNAVAILABLE);
      }
      this.logger.error(
        `Failed to start ${provider.displayName} MCP OAuth for user ${user.id}: ${String(error)}`,
      );
      throw new InternalServerErrorException(
        `Failed to start ${provider.displayName} connection. Please try again.`,
      );
    }
  }

  @Get(':provider/oauth/callback')
  @Public()
  async callback(
    @Param('provider') providerId: string,
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('error') error: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const provider = this.requireProvider(providerId);
    res.redirect(await this.connectors.handleCallback(provider, { code, state, error }));
  }

  /**
   * Activates the grant the OAuth callback parked under `claim` (it redirects
   * with `status=pending&claim=<code>`). Only the user who started the
   * connect can claim it; anyone else gets 403 and the grant is revoked.
   */
  @Post(':provider/claim')
  async claim(
    @CurrentUser() user: RequestUser,
    @Param('provider') providerId: string,
    @Body() body: { claim?: unknown } | undefined,
  ): Promise<{ connector: McpConnectorStatus }> {
    const provider = this.requireProvider(providerId);
    const claim = body?.claim;
    if (typeof claim !== 'string' || !claim.trim() || claim.length > 200) {
      throw new BadRequestException('claim is required');
    }
    try {
      return { connector: await this.connectors.claim(user.id, provider, claim.trim()) };
    } catch (error) {
      if (!(error instanceof McpConnectorClaimError)) throw error;
      if (error.reason === 'forbidden') throw new ForbiddenException(error.message);
      if (error.reason === 'expired') throw new GoneException(error.message);
      throw new BadRequestException(error.message);
    }
  }

  @Post(':provider/disconnect')
  async disconnect(
    @CurrentUser() user: RequestUser,
    @Param('provider') providerId: string,
  ): Promise<{ success: true }> {
    await this.connectors.disconnect(user.id, this.requireProvider(providerId));
    return { success: true };
  }

  private requireProvider(providerId: string): McpConnectorProviderDefinition {
    const provider = this.connectors.getProvider(providerId);
    if (!provider) throw new NotFoundException(`Unknown MCP connector: ${providerId}`);
    return provider;
  }

  private parseReturnTo(returnTo: string | undefined): McpConnectorReturnTarget {
    return returnTo === 'mobile' ||
      returnTo === 'web' ||
      returnTo === 'desktop' ||
      returnTo === 'desktop-dev'
      ? returnTo
      : 'desktop';
  }
}
