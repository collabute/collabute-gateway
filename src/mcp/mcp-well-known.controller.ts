import { Controller, Get } from '@nestjs/common';
import { Public } from '@/common/decorators/public.decorator';
import { McpOAuthService } from './mcp-oauth.service';

@Controller('.well-known')
export class McpWellKnownController {
  constructor(private readonly oauth: McpOAuthService) {}

  @Get('oauth-protected-resource')
  @Public()
  protectedResourceMetadata() {
    return this.oauth.getProtectedResourceMetadata('/api/mcp');
  }
}
