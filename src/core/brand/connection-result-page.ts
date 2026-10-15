import { escapeHtml, renderBrandPage } from './brand-page';

/** Closes a script-opened tab after a short countdown. Needs the CSP nonce. */
function autoCloseScript(nonce: string, ms: number): string {
  return `<script nonce="${escapeHtml(nonce)}">
    (function () {
      var close = document.getElementById('close-tab');
      if (close) close.addEventListener('click', function () { window.close(); });
      if (!window.opener) return;
      var left = ${ms};
      var el = document.getElementById('countdown');
      function tick() { el.textContent = 'Closing this tab in ' + Math.ceil(left / 1000) + '…'; }
      tick();
      var t = setInterval(function () {
        left -= 1000;
        if (left <= 0) { clearInterval(t); window.close(); return; }
        tick();
      }, 1000);
    })();
  </script>`;
}

/** The page a browser lands on after connecting an integration (Linear, Notion, …). */
export function renderConnectionResultPage(input: {
  provider: string;
  status: 'success' | 'error';
  /** Shown on failures as a mono chip. */
  error?: string;
  /** Enables the Close button and auto-close countdown. */
  scriptNonce?: string;
}): string {
  const provider = input.provider;
  const ok = input.status === 'success';
  const detail =
    !ok && input.error
      ? `<span class="chip"><span class="chip-dot"></span>${escapeHtml(input.error)}</span>`
      : '';
  const closeButton = input.scriptNonce
    ? `<button id="close-tab" class="btn btn-ghost" type="button">Close tab</button>`
    : '';

  return renderBrandPage({
    documentTitle: ok ? `${provider} connected` : `${provider} didn’t connect`,
    tone: ok ? 'success' : 'error',
    eyebrow: provider,
    headline: ok ? `${provider} is connected.` : 'That didn’t work.',
    turn: ok ? 'Back to Collabute.' : 'Nothing was connected.',
    lead: ok
      ? `Collabute can now work with ${escapeHtml(provider)}. You can close this tab and head back to the app.`
      : `Collabute couldn’t connect to ${escapeHtml(provider)}. Close this tab and try again from Collabute.`,
    content: `
      ${detail}
      <div class="actions">
        <a class="btn btn-primary" href="collabute://open">Open Collabute</a>
        ${closeButton}
      </div>
      <p id="countdown" class="footnote" aria-live="polite"></p>`,
    bodyEnd: input.scriptNonce ? autoCloseScript(input.scriptNonce, 3000) : '',
  });
}
