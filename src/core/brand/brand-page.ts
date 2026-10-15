import { randomBytes } from 'crypto';

/* ─────────────────────────────────────────────────────────
 * BRAND PAGES
 *
 * Server-rendered pages a browser lands on outside the app: MCP sign-in and
 * consent, device approval, integration OAuth callbacks. Same look as the
 * desktop OAuth page (collabute-desktop/src/main/services/oauth-callback-server.ts):
 * the Night palette, a serif headline with an italic turn, and a hand-drawn
 * night landscape inlined as SVG. No network fonts or images, so the pages
 * work under the strict MCP OAuth CSP.
 *
 *    0ms   copy: opacity 0, 8px down
 *  420ms   copy settled (ease-settle); none under reduced motion
 * ───────────────────────────────────────────────────────── */
export const BRAND_TOKENS = {
  bg: '#0d0d0d',
  fg: '#efe8f2',
  mutedFg: '#a39ea6',
  faintFg: '#77727c',
  lavender: '#b4a5f5',
  mint: '#9fd8b4',
  rose: '#f0a3bf',
  border: '#26252a',
  card: '#141414',
  raised: '#1a191d',
  display: `"Fraunces", "New York", Georgia, serif`,
  ui: `-apple-system, BlinkMacSystemFont, "Geist", "Segoe UI", Roboto, sans-serif`,
  mono: `ui-monospace, "SF Mono", Menlo, Consolas, monospace`,
  ease: 'cubic-bezier(0.22, 1, 0.36, 1)',
} as const;

export type BrandTone = 'neutral' | 'success' | 'error';

/** Collabute mark: three quarters of a disc and a tab with one soft corner. */
const MARK_SVG = `<svg class="mark" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2H22V7A5 5 0 0 1 17 12H22A10 10 0 1 1 12 2Z" fill="currentColor"/></svg>`;

/** Rolling hills under a night sky, with the pearl from the Home scene. */
const LANDSCAPE_SVG = `<svg class="land" viewBox="0 0 1440 420" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
  <defs>
    <radialGradient id="pearl" cx="0.36" cy="0.32" r="0.75">
      <stop offset="0" stop-color="#f6f1f8"/>
      <stop offset="1" stop-color="#8f86a0"/>
    </radialGradient>
    <linearGradient id="meadow" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#2b2244"/>
      <stop offset="1" stop-color="#0f0e13"/>
    </linearGradient>
  </defs>
  <path d="M0 214C140 196 250 204 380 192S600 170 760 196 1060 210 1220 188 1380 192 1440 198V420H0Z" fill="#1f1a2c"/>
  <path d="M0 262C200 236 380 232 560 248S900 286 1120 262 1360 232 1440 238V420H0Z" fill="#251e37"/>
  <circle cx="1120" cy="248" r="16" fill="url(#pearl)"/>
  <path d="M0 318C240 284 470 282 700 300S1120 334 1440 296V420H0Z" fill="url(#meadow)"/>
</svg>`;

const TONE_ACCENT: Record<BrandTone, string> = {
  neutral: BRAND_TOKENS.lavender,
  success: BRAND_TOKENS.lavender,
  error: BRAND_TOKENS.rose,
};

const T = BRAND_TOKENS;

const BRAND_CSS = `
  * { margin: 0; padding: 0; box-sizing: border-box; }
  html { background: ${T.bg}; }
  body {
    min-height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 56px 24px min(30vh, 240px);
    font-family: ${T.ui};
    color: ${T.fg};
    background:
      radial-gradient(70% 38% at 62% 74%, rgb(180 165 245 / 0.16), transparent 70%),
      radial-gradient(120% 60% at 50% 100%, #2c2246 0%, #17131f 48%, ${T.bg} 78%);
    background-attachment: fixed;
    -webkit-font-smoothing: antialiased;
    overflow-x: hidden;
  }
  .land {
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    width: 100%;
    height: 34vh;
    min-height: 180px;
    pointer-events: none;
  }
  .moon {
    position: fixed;
    top: 12vh;
    right: 14vw;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    box-shadow: inset -6px 3px 0 0 #e6dfeb;
    transform: rotate(-20deg);
    opacity: 0.9;
    pointer-events: none;
  }
  main {
    position: relative;
    z-index: 1;
    width: 100%;
    max-width: 540px;
    animation: settle 420ms ${T.ease} both;
  }
  @keyframes settle {
    from { opacity: 0; transform: translateY(8px); }
    to { opacity: 1; transform: none; }
  }
  .eyebrow {
    display: flex;
    align-items: center;
    gap: 10px;
    font-size: 10.5px;
    line-height: 1;
    font-weight: 600;
    letter-spacing: 0.14em;
    text-transform: uppercase;
    color: var(--tone);
  }
  .mark { width: 18px; height: 18px; flex-shrink: 0; color: ${T.fg}; }
  h1 {
    margin-top: 22px;
    font-family: ${T.display};
    font-weight: 400;
    font-size: 44px;
    line-height: 1.04;
    letter-spacing: -0.025em;
    overflow-wrap: anywhere;
  }
  h1 em { display: block; font-style: italic; color: rgb(239 232 242 / 0.86); }
  .lead {
    margin-top: 18px;
    max-width: 440px;
    font-size: 15px;
    line-height: 1.6;
    color: ${T.mutedFg};
  }
  .lead strong { color: ${T.fg}; font-weight: 500; }
  .content { margin-top: 28px; display: grid; gap: 20px; }
  .stack { display: grid; gap: 20px; }

  .panel {
    border: 1px solid ${T.border};
    border-radius: 18px;
    background: rgb(20 20 20 / 0.78);
    backdrop-filter: blur(12px);
    -webkit-backdrop-filter: blur(12px);
  }
  .panel-title {
    padding: 14px 18px 0;
    font-size: 10.5px;
    font-weight: 600;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: ${T.faintFg};
  }
  .perms { list-style: none; padding: 8px 18px 14px; display: grid; }
  .perm {
    display: flex;
    align-items: baseline;
    gap: 12px;
    padding: 8px 0;
    font-size: 14px;
    line-height: 1.45;
    color: ${T.fg};
  }
  .perm + .perm { border-top: 1px solid ${T.border}; }
  .perm::before {
    content: "";
    flex-shrink: 0;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: ${T.lavender};
    transform: translateY(-2px);
  }
  .perm code {
    margin-left: auto;
    padding-left: 12px;
    font-family: ${T.mono};
    font-size: 11px;
    color: ${T.faintFg};
    white-space: nowrap;
  }

  details.panel summary {
    cursor: pointer;
    list-style: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 12px 18px;
    font-size: 13px;
    color: ${T.mutedFg};
  }
  details.panel summary::-webkit-details-marker { display: none; }
  details.panel summary::after {
    content: "";
    width: 7px;
    height: 7px;
    border-right: 1.5px solid currentColor;
    border-bottom: 1.5px solid currentColor;
    transform: rotate(45deg) translateY(-2px);
    transition: transform 200ms ${T.ease};
  }
  details.panel[open] summary::after { transform: rotate(-135deg) translateY(-2px); }
  .meta { display: grid; gap: 12px; padding: 0 18px 16px; }
  .meta-row { display: grid; gap: 4px; }
  .meta-label { font-size: 11px; color: ${T.faintFg}; }
  .meta-value {
    font-family: ${T.mono};
    font-size: 12px;
    line-height: 1.5;
    color: ${T.mutedFg};
    word-break: break-all;
  }

  .actions { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
  .actions form { display: contents; }
  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 44px;
    padding: 0 22px;
    border-radius: 999px;
    border: 1px solid transparent;
    font: 500 14px/1 ${T.ui};
    text-decoration: none;
    cursor: pointer;
    transition: background-color 160ms ease, border-color 160ms ease, color 160ms ease, transform 160ms ${T.ease};
  }
  .btn:active { transform: scale(0.97); }
  .btn:focus-visible { outline: 2px solid ${T.lavender}; outline-offset: 3px; }
  .btn-primary { background: ${T.fg}; color: ${T.bg}; }
  .btn-ghost { background: rgb(13 13 13 / 0.4); color: ${T.fg}; border-color: rgb(239 232 242 / 0.16); }
  .link {
    color: ${T.lavender};
    text-decoration: underline;
    text-decoration-color: rgb(180 165 245 / 0.4);
    text-underline-offset: 3px;
  }

  .field { display: grid; gap: 8px; }
  .field-label { font-size: 13px; color: ${T.mutedFg}; }
  .input {
    width: 100%;
    min-height: 56px;
    padding: 0 18px;
    border: 1px solid ${T.border};
    border-radius: 16px;
    background: rgb(20 20 20 / 0.72);
    color: ${T.fg};
    font: 500 22px/1 ${T.mono};
    letter-spacing: 0.24em;
    text-transform: uppercase;
  }
  .input:focus-visible { outline: none; border-color: ${T.lavender}; box-shadow: 0 0 0 3px rgb(180 165 245 / 0.2); }

  .chip {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    width: fit-content;
    padding: 6px 12px;
    border: 1px solid ${T.border};
    border-radius: 999px;
    background: ${T.card};
    font-family: ${T.mono};
    font-size: 12px;
    color: ${T.mutedFg};
    overflow-wrap: anywhere;
  }
  .chip-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--tone); flex-shrink: 0; }

  .footnote { font-size: 12px; line-height: 1.55; color: ${T.faintFg}; }
  .footnote strong { color: ${T.mutedFg}; font-weight: 500; }

  @media (hover: hover) and (pointer: fine) {
    .btn-primary:hover { background: #ffffff; }
    .btn-ghost:hover { border-color: rgb(239 232 242 / 0.28); background: rgb(239 232 242 / 0.06); }
    .link:hover { text-decoration-color: ${T.lavender}; }
  }
  @media (max-width: 520px) {
    body { padding-top: 40px; }
    h1 { font-size: 36px; }
    .actions .btn { flex: 1 1 100%; }
    .perm code { display: none; }
  }
  @media (prefers-reduced-motion: reduce) {
    main { animation: none; }
    .btn, details.panel summary::after { transition: none; }
  }
`;

/**
 * CSP for a brand page. Helmet's default blocks inline scripts and handlers,
 * so a page that needs a script passes a per-response nonce and tags its one
 * <script> with it.
 */
export function brandPageCsp(scriptNonce?: string): string {
  return [
    "default-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "style-src 'unsafe-inline'",
    "img-src 'self'",
    ...(scriptNonce ? [`script-src 'nonce-${scriptNonce}'`, "connect-src 'self'"] : []),
  ].join('; ');
}

export function createCspNonce(): string {
  return randomBytes(16).toString('base64');
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export type BrandPageInput = {
  documentTitle: string;
  tone?: BrandTone;
  /** Short uppercase label next to the mark. Plain text. */
  eyebrow: string;
  /** Serif headline. Plain text. */
  headline: string;
  /** Italic second line of the headline. Plain text. */
  turn?: string;
  /** Paragraph under the headline. Trusted HTML: escape user values first. */
  lead?: string;
  /** Everything below the lead. Trusted HTML. */
  content?: string;
  /** Extra <head> markup, e.g. a meta refresh. Trusted HTML. */
  headExtra?: string;
  /** Markup placed at the end of <body>, e.g. a script. Trusted HTML. */
  bodyEnd?: string;
};

export function renderBrandPage(input: BrandPageInput): string {
  const tone = input.tone ?? 'neutral';
  const turn = input.turn ? `<em>${escapeHtml(input.turn)}</em>` : '';
  const lead = input.lead ? `<p class="lead">${input.lead}</p>` : '';
  const content = input.content ? `<div class="content">${input.content}</div>` : '';

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="dark" />
    <title>${escapeHtml(input.documentTitle)} · Collabute</title>
    ${input.headExtra ?? ''}
    <style>:root { --tone: ${TONE_ACCENT[tone]}; } ${BRAND_CSS}</style>
  </head>
  <body>
    <div class="moon" aria-hidden="true"></div>
    ${LANDSCAPE_SVG}
    <main>
      <p class="eyebrow">${MARK_SVG}<span>${escapeHtml(input.eyebrow)}</span></p>
      <h1>${escapeHtml(input.headline)}${turn}</h1>
      ${lead}
      ${content}
    </main>
    ${input.bodyEnd ?? ''}
  </body>
</html>`;
}
