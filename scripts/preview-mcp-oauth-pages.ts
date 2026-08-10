import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  renderApprovalFormPage,
  renderApprovalSuccessPage,
  renderAuthorizePage,
  renderOAuthErrorPage,
  renderOAuthRedirectPage,
  renderSignInRequiredPage,
} from '../src/agent/mcp/mcp-oauth-pages';

const outDir = join(process.cwd(), '.tmp', 'mcp-oauth-preview');

const sampleUser = {
  id: 'user_preview',
  email: 'you@collabute.com',
  activeOrganizationId: 'org_preview',
} as const;

const sampleAuthorizeInput = {
  response_type: 'code' as const,
  client_id: 'cursor-mcp',
  client_name: 'Cursor',
  redirect_uri: 'http://localhost:8787/callback',
  scope: 'mcp:read mcp:write meetings:read tasks:read',
  state: 'preview-state',
  code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw6M',
  code_challenge_method: 'S256' as const,
  resource: 'https://collabute-gateway-dev.up.railway.app/api/mcp',
  user: sampleUser,
};

const pages: Array<{ slug: string; title: string; html: string }> = [
  {
    slug: 'consent',
    title: 'Consent',
    html: renderAuthorizePage(sampleAuthorizeInput),
  },
  {
    slug: 'sign-in',
    title: 'Sign in',
    html: renderSignInRequiredPage('/auth/login?return=%2Fapi%2Fmcp%2Foauth%2Fauthorize', 'Cursor'),
  },
  {
    slug: 'complete',
    title: 'Authorization complete',
    html: renderOAuthRedirectPage('http://localhost:8787/callback?code=preview'),
  },
  {
    slug: 'device',
    title: 'Device approval',
    html: renderApprovalFormPage('ABCD-1234', sampleUser.email, 'Cursor', [
      'mcp:read',
      'mcp:write',
      'meetings:read',
    ]),
  },
  {
    slug: 'device-success',
    title: 'Device approved',
    html: renderApprovalSuccessPage('ABCD-1234'),
  },
  {
    slug: 'error',
    title: 'Error',
    html: renderOAuthErrorPage(
      'Authorization failed',
      'Your approval request was incomplete or invalid. Return to Cursor and start authentication again.',
    ),
  },
];

mkdirSync(outDir, { recursive: true });

for (const page of pages) {
  writeFileSync(join(outDir, `${page.slug}.html`), page.html, 'utf8');
}

const indexHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>MCP OAuth page previews</title>
    <style>
      body {
        margin: 0;
        min-height: 100vh;
        font-family: ui-sans-serif, system-ui, sans-serif;
        background: #1a1a1a;
        color: #e7e7e7;
        display: grid;
        place-items: center;
        padding: 24px;
      }
      main { width: min(32rem, 100%); }
      h1 { margin: 0 0 8px; font-size: 1.25rem; }
      p { margin: 0 0 16px; color: #a8a8a8; font-size: 0.875rem; }
      ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
      a {
        display: block;
        padding: 12px 14px;
        border-radius: 8px;
        border: 1px solid #333333;
        background: #232323;
        color: inherit;
        text-decoration: none;
        font-weight: 600;
      }
      a:hover { border-color: #217ce5; }
    </style>
  </head>
  <body>
    <main>
      <h1>MCP OAuth previews</h1>
      <p>Linear design system pages for local review.</p>
      <ul>
        ${pages.map((page) => `<li><a href="./${page.slug}.html">${page.title}</a></li>`).join('')}
      </ul>
    </main>
  </body>
</html>`;

writeFileSync(join(outDir, 'index.html'), indexHtml, 'utf8');

console.log(`Wrote ${pages.length + 1} files to ${outDir}`);
