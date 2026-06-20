import { Controller, Get, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '@/core/common/decorators/public.decorator';

interface OAuthCallbackQuery {
  provider?: string;
  status?: 'success' | 'error';
  error?: string;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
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

    const safeProvider = escapeHtml(providerName);
    const safeMessage = escapeHtml(message);

    /* ─────────────────────────────────────────────────────────
     * OAUTH COMPLETE PAGE — Design tokens (matches app index.css)
     *
     * Animation storyboard:
     *    0ms   card initial: opacity 0, scale 0.96
     *  150ms   card visible: opacity 1, scale 1 (ease-out)
     *  300ms   icon subtle scale-in (success/error)
     * ───────────────────────────────────────────────────────── */
    const TOKENS = {
      bg: '#121212',
      card: '#1b1c1d',
      border: '#2a2a2a',
      muted: '#1e1e1e',
      fg: '#f5f5f5',
      mutedFg: '#a3a3a3',
      hintFg: '#737373',
      success: '#22c55e',
      successBg: 'rgba(34, 197, 94, 0.15)',
      successBorder: 'rgba(34, 197, 94, 0.3)',
      error: '#ef4444',
      errorBg: 'rgba(239, 68, 68, 0.15)',
      errorBorder: 'rgba(239, 68, 68, 0.3)',
      radius: '0.5rem',
      radiusSm: '0.375rem',
      cardAppearMs: 150,
      autoCloseMs: 3000,
    };

    const html = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(title)} - Collabute</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      background: ${TOKENS.bg};
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      color: ${TOKENS.fg};
      -webkit-font-smoothing: antialiased;
    }
    .page { width: 100%; max-width: 420px; padding: 1.5rem; }
    .card {
      background: ${TOKENS.card};
      border: 1px solid ${TOKENS.border};
      border-radius: ${TOKENS.radius};
      overflow: hidden;
      animation: cardAppear ${TOKENS.cardAppearMs}ms ease-out forwards;
    }
    @keyframes cardAppear {
      from { opacity: 0; transform: scale(0.96); }
      to { opacity: 1; transform: scale(1); }
    }
    @media (prefers-reduced-motion: reduce) {
      .card { animation: none; }
    }
    .card-inner {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 1rem 1.25rem;
      gap: 1rem;
    }
    .card-left { display: flex; align-items: center; gap: 1rem; }
    .icon-wrap {
      width: 2.5rem; height: 2.5rem;
      border-radius: 50%;
      display: flex; align-items: center; justify-content: center;
      flex-shrink: 0;
      font-size: 1.25rem;
      font-weight: 500;
    }
    .icon-wrap.success {
      background: ${TOKENS.successBg};
      color: ${TOKENS.success};
      border: 1px solid ${TOKENS.successBorder};
    }
    .icon-wrap.error {
      background: ${TOKENS.errorBg};
      color: ${TOKENS.error};
      border: 1px solid ${TOKENS.errorBorder};
    }
    .card-text { display: flex; flex-direction: column; gap: 0.125rem; }
    .card-title { font-size: 0.875rem; font-weight: 500; color: ${TOKENS.fg}; }
    .card-desc { font-size: 0.75rem; color: ${TOKENS.mutedFg}; line-height: 1.4; }
    .status-badge {
      font-size: 0.75rem; font-weight: 500;
      padding: 0.25rem 0.5rem;
      border-radius: ${TOKENS.radiusSm};
      flex-shrink: 0;
    }
    .status-badge.success {
      background: ${TOKENS.successBg};
      color: ${TOKENS.success};
      border: 1px solid ${TOKENS.successBorder};
    }
    .status-badge.error {
      background: ${TOKENS.errorBg};
      color: ${TOKENS.error};
      border: 1px solid ${TOKENS.errorBorder};
    }
    .hint {
      font-size: 0.8125rem;
      color: ${TOKENS.hintFg};
      padding: 0.875rem 1rem;
      background: ${TOKENS.muted};
      border-top: 1px solid ${TOKENS.border};
      border-radius: 0 0 ${TOKENS.radius} ${TOKENS.radius};
    }
    .actions { display: flex; flex-direction: column; gap: 0.5rem; margin-top: 1rem; }
    .btn {
      display: inline-flex; align-items: center; justify-content: center;
      padding: 0.5rem 1rem;
      border-radius: ${TOKENS.radius};
      font-size: 0.875rem; font-weight: 500;
      cursor: pointer;
      transition: background 0.15s ease, color 0.15s ease;
      text-decoration: none; border: none; width: 100%;
    }
    .btn-primary { background: #ffffff; color: #121212; }
    .btn-primary:hover { background: rgba(255, 255, 255, 0.9); }
    .btn-outline { background: transparent; color: ${TOKENS.mutedFg}; border: 1px solid ${TOKENS.border}; }
    .btn-outline:hover { background: ${TOKENS.card}; color: ${TOKENS.fg}; }
    .countdown { font-size: 0.75rem; color: ${TOKENS.hintFg}; text-align: center; margin-top: 0.5rem; }
  </style>
</head>
<body>
  <div class="page">
    <div class="card">
      <div class="card-inner">
        <div class="card-left">
          <div class="icon-wrap ${isSuccess ? 'success' : 'error'}">${isSuccess ? '✓' : '✕'}</div>
          <div class="card-text">
            <span class="card-title">${safeProvider}</span>
            <span class="card-desc">${safeMessage}</span>
          </div>
        </div>
        <span class="status-badge ${isSuccess ? 'success' : 'error'}">${isSuccess ? 'Connected' : 'Failed'}</span>
      </div>
      <div class="hint">You can close this tab and return to the Collabute app.</div>
    </div>
    <div class="actions">
      <button class="btn btn-primary" onclick="window.close()">Close Window</button>
      <a class="btn btn-outline" href="collabute://open">Open Collabute</a>
    </div>
    <div id="countdown" class="countdown"></div>
  </div>
  <script>
    (function(){
      if (!window.opener) return;
      var ms = ${TOKENS.autoCloseMs};
      var el = document.getElementById('countdown');
      el.textContent = 'Closing in ' + (ms/1000) + '…';
      var t = setInterval(function(){
        ms -= 1000;
        if (ms <= 0) { clearInterval(t); window.close(); return; }
        el.textContent = 'Closing in ' + (ms/1000) + '…';
      }, 1000);
    })();
  </script>
</body>
</html>`;

    res.setHeader('Content-Type', 'text/html');
    res.send(html);
  }
}
