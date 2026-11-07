import { brandPageCsp, escapeHtml, renderBrandPage } from '@/core/brand/brand-page';
import type { RequestUser } from '@/identity/session/types';

export const MCP_OAUTH_PAGE_CSP = brandPageCsp();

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

/** What each scope lets the app do, in the words shown on the consent page. */
const SCOPE_LABELS: Record<string, string> = {
  'memory:read': 'Read your workspace memory and what Flow remembers about you',
  'memory:write': 'Save, change and delete what Flow remembers about you',
  'meeting:read': 'Read meetings, notes and transcripts',
  'meeting:write': 'Create and update meetings',
  'linear:read': 'Read Linear issues',
  'linear:write': 'Create and change Linear issues for you in your Linear account',
  'jira:read': 'Read Jira issues',
  'slack:read': 'Read Slack messages Collabute can see',
  'calendar:read': 'Read your calendar',
  'calendar:write': 'Create and update calendar events',
  'gmail:read': 'Read Gmail',
  'vercel:read': 'Read Vercel deployments',
  'github:read': 'Read GitHub repositories and pull requests',
  'posthog:read': 'Read PostHog analytics',
  'notion:read': 'Read Notion pages',
  'notion:write': 'Create and update Notion pages',
  'write:propose': 'Propose changes for you to approve',
  'notify:write': 'Send you messages in your Collabute inbox',
  'voice:transcribe': 'Turn your speech into text with Collabute dictation',
};

/** Hosts and URL schemes of MCP clients we can name when they don't send client_name. */
const KNOWN_CLIENTS: { name: string; schemes?: string[]; hosts?: string[] }[] = [
  { name: 'Cursor', schemes: ['cursor:'], hosts: ['cursor.com', 'cursor.sh'] },
  { name: 'Devin', hosts: ['devin.ai', 'cognition.ai'] },
  { name: 'Claude', schemes: ['claude:'], hosts: ['claude.ai', 'claude.com', 'anthropic.com'] },
  { name: 'ChatGPT', hosts: ['chatgpt.com', 'openai.com'] },
  { name: 'VS Code', schemes: ['vscode:', 'vscode-insiders:'], hosts: ['vscode.dev'] },
  { name: 'Windsurf', schemes: ['windsurf:'], hosts: ['windsurf.com', 'codeium.com'] },
];

const GENERIC_CLIENT = 'your app';

/**
 * A human name for the MCP client. Dynamically registered clients usually
 * arrive with only an opaque client_id, so fall back to the redirect address
 * before settling on "your app". Never shows the raw client_id.
 */
export function describeMcpClient(input: {
  clientName?: string | null;
  redirectUri?: string | null;
}): string {
  const name = input.clientName?.trim();
  if (name && !/^clbt_mcp_client_/i.test(name)) return name;
  if (!input.redirectUri) return GENERIC_CLIENT;
  try {
    const url = new URL(input.redirectUri);
    const host = url.hostname.toLowerCase();
    const known = KNOWN_CLIENTS.find(
      (client) =>
        client.schemes?.includes(url.protocol) ||
        client.hosts?.some((h) => host === h || host.endsWith(`.${h}`)),
    );
    return known?.name ?? GENERIC_CLIENT;
  } catch {
    return GENERIC_CLIENT;
  }
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function renderAuthorizeHiddenFields(
  input: AuthorizePageInput,
  decision: 'approve' | 'deny',
): string {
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

function renderPermissions(scopes: string[]): string {
  const values = scopes.filter(Boolean);
  const items = values.length
    ? values.map(
        (scope) =>
          `<li class="perm"><span>${escapeHtml(SCOPE_LABELS[scope] ?? scope)}</span><code>${escapeHtml(scope)}</code></li>`,
      )
    : ['<li class="perm"><span>Use Collabute tools in your active workspace</span></li>'];
  return `
    <section class="panel" aria-label="Requested permissions">
      <p class="panel-title">It will be able to</p>
      <ul class="perms">${items.join('')}</ul>
    </section>`;
}

const REVOKE_FOOTNOTE = `<p class="footnote">You can disconnect it anytime from <strong>Settings → MCP</strong> in Collabute.</p>`;

export function renderSignInRequiredPage(loginPath: string, clientLabel: string): string {
  const app = escapeHtml(clientLabel);
  return renderBrandPage({
    documentTitle: 'Sign in',
    eyebrow: `Connect ${clientLabel}`,
    headline: 'Sign in to Collabute.',
    turn: `Then connect ${clientLabel}.`,
    lead: `<strong>${capitalize(app)}</strong> wants to use your Collabute workspace. Sign in first. You’ll see exactly what it can access before anything is shared.`,
    content: `
      <div class="actions">
        <a class="btn btn-primary" href="${escapeHtml(loginPath)}">Sign in to Collabute</a>
      </div>`,
  });
}

export function renderAuthorizePage(input: AuthorizePageInput): string {
  const clientLabel = describeMcpClient({
    clientName: input.client_name,
    redirectUri: input.redirect_uri,
  });
  const scopes = (input.scope ?? '')
    .split(/\s+/)
    .map((entry) => entry.trim())
    .filter(Boolean);

  return renderBrandPage({
    documentTitle: `Connect ${clientLabel}`,
    eyebrow: 'Connect an app',
    headline: `Connect ${clientLabel}.`,
    turn: 'To your workspace.',
    lead: `Signed in as <strong>${escapeHtml(input.user.email)}</strong>. ${escapeHtml(capitalize(clientLabel))} will work in your active workspace with the access below.`,
    content: `
      ${renderPermissions(scopes)}
      <details class="panel">
        <summary>Connection details</summary>
        <div class="meta">
          <div class="meta-row">
            <span class="meta-label">App ID</span>
            <span class="meta-value">${escapeHtml(input.client_id)}</span>
          </div>
          <div class="meta-row">
            <span class="meta-label">Returns to</span>
            <span class="meta-value">${escapeHtml(input.redirect_uri)}</span>
          </div>
        </div>
      </details>
      <div class="actions">
        <form method="post" action="/api/mcp/oauth/authorize">
          ${renderAuthorizeHiddenFields(input, 'approve')}
          <button class="btn btn-primary" type="submit">Allow access</button>
        </form>
        <form method="post" action="/api/mcp/oauth/authorize">
          ${renderAuthorizeHiddenFields(input, 'deny')}
          <button class="btn btn-ghost" type="submit">Deny</button>
        </form>
      </div>
      ${REVOKE_FOOTNOTE}`,
  });
}

export function renderApprovalFormPage(
  userCode: string,
  userEmail: string,
  clientName?: string | null,
  scopes?: string[],
): string {
  const clientLabel = describeMcpClient({ clientName });
  return renderBrandPage({
    documentTitle: 'Approve device',
    eyebrow: 'Device sign-in',
    headline: 'Approve this device.',
    turn: 'Check the code matches.',
    lead: `Signed in as <strong>${escapeHtml(userEmail)}</strong>. Only approve if this code is the one shown in ${escapeHtml(clientLabel)}.`,
    content: `
      ${renderPermissions(scopes ?? [])}
      <form method="post" action="/api/mcp/oauth/device/approve" class="stack">
        <label class="field">
          <span class="field-label">Device code</span>
          <input
            class="input"
            name="userCode"
            type="text"
            value="${escapeHtml(userCode)}"
            required
            autocomplete="off"
            spellcheck="false"
          />
        </label>
        <div class="actions">
          <button class="btn btn-primary" type="submit">Approve device</button>
        </div>
      </form>
      ${REVOKE_FOOTNOTE}`,
  });
}

export function renderApprovalSuccessPage(userCode: string): string {
  return renderBrandPage({
    documentTitle: 'Device approved',
    tone: 'success',
    eyebrow: 'Device sign-in',
    headline: 'Device approved.',
    turn: 'Back to your app.',
    lead: 'It can use your Collabute workspace now. Return to it to finish setup, then close this tab.',
    content: `<span class="chip"><span class="chip-dot"></span>${escapeHtml(userCode)}</span>`,
  });
}

export function renderOAuthRedirectPage(
  redirectUrl: string,
  outcome: 'approved' | 'denied' = 'approved',
): string {
  const safeUrl = escapeHtml(redirectUrl);
  const clientLabel = describeMcpClient({ redirectUri: redirectUrl });
  const approved = outcome === 'approved';
  return renderBrandPage({
    documentTitle: approved ? 'Access granted' : 'Access denied',
    tone: approved ? 'success' : 'error',
    eyebrow: `Connect ${clientLabel}`,
    headline: approved ? 'Access granted.' : 'Access denied.',
    turn: approved ? `Back to ${clientLabel}.` : 'Nothing was shared.',
    lead: approved
      ? `Returning you to ${escapeHtml(clientLabel)}. Keep it open while the connection finishes.`
      : `${escapeHtml(capitalize(clientLabel))} won’t get access to your workspace. You can connect it later.`,
    content: `<p class="footnote">If nothing happens, <a class="link" href="${safeUrl}">return to ${escapeHtml(clientLabel)}</a>.</p>`,
    headExtra: `<meta http-equiv="refresh" content="0;url=${safeUrl}" />`,
  });
}

export function renderOAuthErrorPage(title: string, message: string): string {
  return renderBrandPage({
    documentTitle: title,
    tone: 'error',
    eyebrow: 'Connect an app',
    headline: title.endsWith('.') ? title : `${title}.`,
    turn: 'Nothing was connected.',
    lead: escapeHtml(message),
  });
}
