import { Controller, Get, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { brandPageCsp, createCspNonce } from '@/core/brand/brand-page';
import { renderConnectionResultPage } from '@/core/brand/connection-result-page';
import { Public } from '@/core/common/decorators/public.decorator';

interface OAuthCallbackQuery {
  provider?: string;
  status?: 'success' | 'error';
  error?: string;
}

@Controller('auth/oauth')
export class OAuthCallbackController {
  @Public()
  @Get('complete')
  handleOAuthComplete(@Query() query: OAuthCallbackQuery, @Res() res: Response): void {
    const { provider = 'Integration', status = 'success', error } = query;
    const providerName = provider.charAt(0).toUpperCase() + provider.slice(1);
    const nonce = createCspNonce();

    res.setHeader('Content-Type', 'text/html');
    res.setHeader('Content-Security-Policy', brandPageCsp(nonce));
    res.send(
      renderConnectionResultPage({
        provider: providerName,
        status: status === 'error' ? 'error' : 'success',
        error,
        scriptNonce: nonce,
      }),
    );
  }
}
