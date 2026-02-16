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
      font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Display', 'Inter', sans-serif;
      background: #121212;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      color: #f5f5f5;
    }
    .container {
      text-align: center;
      padding: 3rem;
      max-width: 400px;
    }
    .icon {
      width: 72px;
      height: 72px;
      margin: 0 auto 1.5rem;
      border-radius: 50%;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 2rem;
      font-weight: 300;
    }
    .icon.success {
      background: rgba(58, 157, 221, 0.15);
      color: #3a9ddd;
      border: 1px solid rgba(58, 157, 221, 0.3);
    }
    .icon.error {
      background: rgba(239, 68, 68, 0.15);
      color: #ef4444;
      border: 1px solid rgba(239, 68, 68, 0.3);
    }
    h1 {
      font-size: 1.5rem;
      font-weight: 500;
      margin-bottom: 0.75rem;
      color: #f5f5f5;
      letter-spacing: -0.02em;
    }
    p {
      color: #a3a3a3;
      font-size: 0.9375rem;
      line-height: 1.5;
      margin-bottom: 1.5rem;
    }
    .hint {
      font-size: 0.8125rem;
      color: #737373;
      padding: 0.875rem 1rem;
      background: #1b1c1d;
      border: 1px solid #2a2a2a;
      border-radius: 6px;
    }
    .close-btn {
      display: inline-block;
      margin-top: 1.25rem;
      padding: 0.625rem 1.5rem;
      background: #3a9ddd;
      color: #ffffff;
      border: none;
      border-radius: 6px;
      font-size: 0.875rem;
      font-weight: 500;
      cursor: pointer;
      transition: all 0.15s ease;
    }
    .close-btn:hover {
      background: #2d8bc7;
    }
    .close-btn:active {
      transform: scale(0.98);
    }
    .open-app-btn {
      display: inline-block;
      margin-top: 0.75rem;
      padding: 0.625rem 1.5rem;
      background: transparent;
      color: #a3a3a3;
      border: 1px solid #2a2a2a;
      border-radius: 6px;
      font-size: 0.875rem;
      font-weight: 500;
      cursor: pointer;
      transition: all 0.15s ease;
      text-decoration: none;
    }
    .open-app-btn:hover {
      background: #1b1c1d;
      color: #f5f5f5;
    }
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
    <br>
    <a class="open-app-btn" href="collabute://open">Open Collabute</a>
  </div>
  <script>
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
