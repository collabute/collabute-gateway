import { Controller, Get, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '@/common/decorators/public.decorator';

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

    const isSuccess = status === 'success';
    const title = isSuccess ? `${providerName} Connected` : `${providerName} Connection Failed`;
    const message = isSuccess
      ? `${providerName} has been successfully connected to your account.`
      : error || 'An error occurred while connecting. Please try again.';

    const html = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title} - Collabute</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      background: linear-gradient(135deg, #0a0a0a 0%, #1a1a2e 100%);
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      color: #fff;
    }
    .container {
      text-align: center;
      padding: 3rem;
      max-width: 420px;
    }
    .icon {
      width: 80px;
      height: 80px;
      margin: 0 auto 1.5rem;
      border-radius: 50%;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 2.5rem;
    }
    .icon.success { background: rgba(34, 197, 94, 0.2); }
    .icon.error { background: rgba(239, 68, 68, 0.2); }
    h1 {
      font-size: 1.75rem;
      font-weight: 600;
      margin-bottom: 0.75rem;
      color: #fff;
    }
    p {
      color: #a1a1aa;
      font-size: 1rem;
      line-height: 1.6;
      margin-bottom: 2rem;
    }
    .hint {
      font-size: 0.875rem;
      color: #71717a;
      padding: 1rem;
      background: rgba(255, 255, 255, 0.05);
      border-radius: 8px;
    }
    .close-btn {
      display: inline-block;
      margin-top: 1.5rem;
      padding: 0.75rem 2rem;
      background: #3b82f6;
      color: #fff;
      border: none;
      border-radius: 8px;
      font-size: 0.9rem;
      font-weight: 500;
      cursor: pointer;
      transition: background 0.2s;
    }
    .close-btn:hover { background: #2563eb; }
  </style>
</head>
<body>
  <div class="container">
    <div class="icon ${isSuccess ? 'success' : 'error'}">
      ${isSuccess ? '✓' : '✕'}
    </div>
    <h1>${title}</h1>
    <p>${message}</p>
    <div class="hint">
      You can close this tab and return to the Collabute app.
    </div>
    <button class="close-btn" onclick="window.close()">Close Window</button>
  </div>
  <script>
    // Auto-close after 3 seconds if opened as popup
    if (window.opener) {
      setTimeout(() => window.close(), 3000);
    }
  </script>
</body>
</html>`;

    res.setHeader('Content-Type', 'text/html');
    res.send(html);
  }
}
