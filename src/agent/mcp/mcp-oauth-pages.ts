import type { RequestUser } from '@/identity/session/types';

/** Collabute product tokens (matches collabute-desktop/src/renderer/index.css dark theme) */
const COLLABUTE_TOKENS = `
  --background: #1a1a1a;
  --foreground: #e7e7e7;
  --card: #232323;
  --card-foreground: #e7e7e7;
  --primary: #ffffff;
  --primary-foreground: #121212;
  --secondary: #262626;
  --secondary-foreground: #e7e7e7;
  --muted: #262626;
  --muted-foreground: #a8a8a8;
  --accent: #217ce5;
  --accent-foreground: #ffffff;
  --border: #333333;
  --input: #333333;
  --ring: #217ce5;
  --success: #22c55e;
  --success-soft: rgba(34, 197, 94, 0.15);
  --success-border: rgba(34, 197, 94, 0.3);
  --radius: 0.625rem;
`;

const PAGE_CSS = `
  *, *::before, *::after { box-sizing: border-box; }
  html, body { margin: 0; min-height: 100%; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    background:
      radial-gradient(circle at 12% 0%, color-mix(in srgb, var(--accent) 22%, transparent), transparent 42%),
      radial-gradient(circle at 90% 100%, color-mix(in srgb, var(--accent) 12%, transparent), transparent 36%),
      var(--background);
    color: var(--foreground);
    -webkit-font-smoothing: antialiased;
    display: grid;
    place-items: center;
    padding: 24px 16px;
  }
  .ds { width: min(28rem, 100%); }
  .ds-card {
    background: var(--card);
    color: var(--card-foreground);
    border: 1px solid var(--border);
    border-radius: calc(var(--radius) + 2px);
    padding: 24px;
    box-shadow:
      0 20px 40px -28px rgba(0, 0, 0, 0.8),
      0 1px 0 rgba(255, 255, 255, 0.06) inset;
  }
  .ds-display {
    margin: 0 0 8px;
    font-size: 1.375rem;
    line-height: 1.25;
    font-weight: 600;
    letter-spacing: -0.02em;
  }
  .ds-supporting {
    margin: 0 0 20px;
    font-size: 0.875rem;
    line-height: 1.5;
    color: var(--muted-foreground);
  }
  .ds-supporting strong { color: var(--foreground); font-weight: 600; }
  .ds-stack { display: flex; flex-direction: column; gap: 12px; }
  .ds-stack-tight { display: flex; flex-direction: column; gap: 12px; margin-top: 12px; }
  .ds-scope-list {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin: 0 0 16px;
    padding: 0;
    list-style: none;
  }
  .ds-badge {
    display: inline-flex;
    align-items: center;
    padding: 4px 8px;
    border-radius: calc(var(--radius) - 2px);
    border: 1px solid color-mix(in srgb, var(--accent) 38%, var(--border));
    background: color-mix(in srgb, var(--accent) 12%, var(--muted));
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 0.6875rem;
    line-height: 1.2;
    color: var(--foreground);
  }
  .ds-details {
    margin: 0 0 20px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: color-mix(in srgb, var(--background) 72%, var(--card));
    overflow: hidden;
  }
  .ds-details summary {
    cursor: pointer;
    list-style: none;
    padding: 10px 12px;
    font-size: 0.8125rem;
    font-weight: 500;
    color: var(--muted-foreground);
  }
  .ds-details summary::-webkit-details-marker { display: none; }
  .ds-meta {
    padding: 0 12px 12px;
    display: grid;
    gap: 10px;
  }
  .ds-meta-row {
    display: grid;
    gap: 4px;
    font-size: 0.75rem;
  }
  .ds-meta-label { color: var(--muted-foreground); }
  .ds-meta-value {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    word-break: break-all;
    color: var(--foreground);
  }
  .ds-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 100%;
    min-height: 2.25rem;
    padding: 0 14px;
    border-radius: var(--radius);
    border: 1px solid transparent;
    font-size: 0.875rem;
    font-weight: 600;
    line-height: 1;
    cursor: pointer;
    text-decoration: none;
    transition: background-color 150ms ease, border-color 150ms ease, color 150ms ease;
  }
  .ds-btn:focus-visible {
    outline: 2px solid var(--ring);
    outline-offset: 2px;
  }
  .ds-btn-primary {
    background: var(--primary);
    color: var(--primary-foreground);
  }
  .ds-btn-secondary {
    background: transparent;
    color: var(--muted-foreground);
    border-color: var(--border);
  }
  .ds-btn-link {
    width: auto;
    padding: 0;
    min-height: auto;
    background: transparent;
    color: var(--accent);
    border: 0;
    font-weight: 500;
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .ds-field-label {
    display: block;
    margin-bottom: 6px;
    font-size: 0.8125rem;
    font-weight: 500;
    color: var(--foreground);
  }
  .ds-input {
    width: 100%;
    min-height: 2.25rem;
    padding: 0 12px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--input);
    color: var(--foreground);
    font-size: 0.875rem;
  }
  .ds-input:focus-visible {
    outline: 2px solid var(--ring);
    outline-offset: 1px;
    border-color: var(--ring);
  }
  .ds-footnote {
    margin: 14px 0 0;
    font-size: 0.75rem;
    line-height: 1.45;
    color: var(--muted-foreground);
  }
  .ds-success .ds-display { color: var(--success); }
  .ds-success-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin-bottom: 12px;
    padding: 4px 10px;
    border-radius: 999px;
    border: 1px solid var(--success-border);
    background: var(--success-soft);
    color: var(--success);
    font-size: 0.75rem;
    font-weight: 600;
  }
  @media (hover: hover) and (pointer: fine) {
    .ds-btn-primary:hover { background: rgba(255, 255, 255, 0.9); }
    .ds-btn-secondary:hover {
      color: var(--foreground);
      border-color: color-mix(in srgb, var(--accent) 40%, var(--border));
      background: color-mix(in srgb, var(--accent) 8%, transparent);
    }
    .ds-btn-link:hover { color: color-mix(in srgb, var(--accent) 85%, white); }
  }
  @media (max-width: 480px) {
    .ds-card { padding: 20px 16px; }
  }
  @media (prefers-reduced-motion: reduce) {
    .ds-btn { transition: none; }
  }
`;

export const MCP_OAUTH_PAGE_CSP =
  "default-src 'none'; base-uri 'none'; form-action 'self'; style-src 'unsafe-inline'; img-src 'self'";

export type AuthorizePageInput = {
  response_type: 'code';
  client_id: string;
  client_name?: string;
  redirect_uri: string;
  scope?: string;
  state?: string;
  code_challenge: string;
  code_challenge_method: 'S256';
  resource?: string;
  user: RequestUser;
};

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function renderPageShell(title: string, body: string, headExtra = ''): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(title)}</title>
    ${headExtra}
    <style>:root {${COLLABUTE_TOKENS}} ${PAGE_CSS}</style>
  </head>
  <body>
    <main class="ds">${body}</main>
  </body>
</html>`;
}

function renderBrandFootnote(): string {
  return `<p class="ds-footnote">Secured by Collabute MCP</p>`;
}

function renderAuthorizeHiddenFields(input: AuthorizePageInput, decision: 'approve' | 'deny'): string {
  return `
    <input type="hidden" name="decision" value="${decision}" />
    <input type="hidden" name="response_type" value="code" />
    <input type="hidden" name="client_id" value="${escapeHtml(input.client_id)}" />
    <input type="hidden" name="client_name" value="${escapeHtml(input.client_name ?? '')}" />
    <input type="hidden" name="redirect_uri" value="${escapeHtml(input.redirect_uri)}" />
    <input type="hidden" name="scope" value="${escapeHtml(input.scope ?? '')}" />
    <input type="hidden" name="state" value="${escapeHtml(input.state ?? '')}" />
    <input type="hidden" name="code_challenge" value="${escapeHtml(input.code_challenge)}" />
    <input type="hidden" name="code_challenge_method" value="${escapeHtml(input.code_challenge_method)}" />
    ${input.resource ? `<input type="hidden" name="resource" value="${escapeHtml(input.resource)}" />` : ''}
  `;
}

function renderScopeList(scopes: string[]): string {
  const values = scopes.filter(Boolean);
  const items = (values.length ? values : ['default']).map(
    (scope) => `<li class="ds-badge">${escapeHtml(scope)}</li>`,
  );
  return `<ul class="ds-scope-list" aria-label="Requested permissions">${items.join('')}</ul>`;
}

export function renderSignInRequiredPage(loginPath: string, clientName: string): string {
  const body = `
    <section class="ds-card">
      <h1 class="ds-display">Sign in to continue</h1>
      <p class="ds-supporting">
        Connect your Collabute account to authorize <strong>${escapeHtml(clientName)}</strong>.
      </p>
      <div class="ds-stack">
        <a class="ds-btn ds-btn-primary" href="${escapeHtml(loginPath)}">Sign in to Collabute</a>
      </div>
      <p class="ds-footnote">You will return here to review permissions after sign in.</p>
      ${renderBrandFootnote()}
    </section>
  `;
  return renderPageShell('Sign in required', body);
}

export function renderAuthorizePage(input: AuthorizePageInput): string {
  const clientLabel = escapeHtml(input.client_name ?? input.client_id);
  const scopes = (input.scope ?? '')
    .split(/\s+/)
    .map((entry) => entry.trim())
    .filter(Boolean);

  const body = `
    <section class="ds-card">
      <h1 class="ds-display">Connect ${clientLabel}</h1>
      <p class="ds-supporting">
        Signed in as <strong>${escapeHtml(input.user.email)}</strong>.
        This client can access your active organization using the permissions below.
      </p>
      ${renderScopeList(scopes)}
      <details class="ds-details">
        <summary>Advanced connection details</summary>
        <div class="ds-meta">
          <div class="ds-meta-row">
            <span class="ds-meta-label">Application ID</span>
            <span class="ds-meta-value">${escapeHtml(input.client_id)}</span>
          </div>
          <div class="ds-meta-row">
            <span class="ds-meta-label">Return address</span>
            <span class="ds-meta-value">${escapeHtml(input.redirect_uri)}</span>
          </div>
        </div>
      </details>
      <div class="ds-stack">
        <form method="post" action="/api/mcp/oauth/authorize">
          ${renderAuthorizeHiddenFields(input, 'approve')}
          <button class="ds-btn ds-btn-primary" type="submit">Approve access</button>
        </form>
        <form method="post" action="/api/mcp/oauth/authorize">
          ${renderAuthorizeHiddenFields(input, 'deny')}
          <button class="ds-btn ds-btn-secondary" type="submit">Deny access</button>
        </form>
      </div>
      ${renderBrandFootnote()}
    </section>
  `;

  return renderPageShell('Authorize MCP Client', body);
}

export function renderApprovalFormPage(
  userCode: string,
  userEmail: string,
  clientName?: string | null,
  scopes?: string[],
): string {
  const body = `
    <section class="ds-card">
      <h1 class="ds-display">Approve device access</h1>
      <p class="ds-supporting">
        Signed in as <strong>${escapeHtml(userEmail)}</strong> for
        <strong>${escapeHtml(clientName || 'MCP Client')}</strong>.
      </p>
      ${renderScopeList(scopes ?? [])}
      <form method="post" action="/api/mcp/oauth/device/approve">
        <label class="ds-field-label" for="userCode">Device code</label>
        <input
          id="userCode"
          class="ds-input"
          name="userCode"
          type="text"
          value="${escapeHtml(userCode)}"
          required
          autocomplete="off"
          spellcheck="false"
        />
        <div class="ds-stack-tight">
          <button class="ds-btn ds-btn-primary" type="submit">Approve access</button>
        </div>
      </form>
      ${renderBrandFootnote()}
    </section>
  `;

  return renderPageShell('Approve Collabute MCP Access', body);
}

export function renderApprovalSuccessPage(userCode: string): string {
  const body = `
    <section class="ds-card ds-success">
      <span class="ds-success-chip">Approved</span>
      <h1 class="ds-display">Device access granted</h1>
      <p class="ds-supporting">
        Code <span class="ds-meta-value">${escapeHtml(userCode)}</span> is authorized.
        Return to your MCP client to finish setup.
      </p>
    </section>
  `;

  return renderPageShell('MCP access approved', body);
}

export function renderOAuthRedirectPage(redirectUrl: string): string {
  const safeUrl = escapeHtml(redirectUrl);
  const body = `
    <section class="ds-card ds-success">
      <span class="ds-success-chip">Approved</span>
      <h1 class="ds-display">Authorization complete</h1>
      <p class="ds-supporting">
        Returning to Cursor. Keep Cursor open while the connection finishes.
      </p>
      <p class="ds-footnote">
        If nothing happens,
        <a class="ds-btn ds-btn-link" href="${safeUrl}">return to Cursor manually</a>.
      </p>
      ${renderBrandFootnote()}
    </section>
  `;

  return renderPageShell(
    'Authorization complete',
    body,
    `<meta http-equiv="refresh" content="0;url=${safeUrl}" />`,
  );
}

export function renderOAuthErrorPage(title: string, message: string): string {
  const body = `
    <section class="ds-card">
      <h1 class="ds-display">${escapeHtml(title)}</h1>
      <p class="ds-supporting">${escapeHtml(message)}</p>
      ${renderBrandFootnote()}
    </section>
  `;

  return renderPageShell(title, body);
}
